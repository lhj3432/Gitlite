/* ============================================================
 * page-repo.js — 仓库主页：代码、议题、拉取请求、Actions、发布等
 * ============================================================ */
(function () {
  'use strict';
  var U = window.Util, UI = window.UI, P = (window.Pages = window.Pages || {});

  /* 按用户要求只留四枚：代码 / Actions / 发布 / 更多。
     议题与拉取请求不再占顶栏——仓库级列表挪进「更多」菜单，
     「我的议题 / 我的拉取请求」照旧在「我的」页，功能一条没少。 */
  /* label 存中文原句，画的时候再 t()：模块只加载一次，写成
     window.I18n.t('代码') 会把启动时的语言**冻结**在按钮上 ——
     运行时切到英文，这一排还是中文（1.4.2 修的就是这个）。 */
  var TABS = [
    { key: 'code', label: '代码', icon: 'code' },
    { key: 'actions', label: 'Actions', icon: 'workflow' },
    { key: 'releases', label: '发布', icon: 'tag' },
    { key: 'more', label: '更多', icon: 'three-bars' }
  ];
  var TAB_KEYS = TABS.map(function (t) { return t.key; });

  /* tabX：每个仓库各自记住 tab 栏横向滚到哪了。
     原来每次进/切 tab 都是全新 DOM，scrollLeft 一律归零 —— 用户为了够到最右的
     「发布」「更多」，每次都得重新拉一遍，拉完一刷新还弹回最左。

     tabX 只是内存里的值，SPA 内部切 tab 够用，但 App 重启 / WebView 重载后
     JS 重新执行，它就归零了。要真正做到「刷新后还在原位」，必须落盘一份，
     见下面的 rememberTabX / readTabX（走 Store，它优先写原生侧存储）。

     navTo：用户亲手点了哪个 tab。用来区分「主动导航」和「被动刷新」——
     主动点的要滚到可见，被动刷新的则一步都不能挪。 */
  /* 议题数 / PR 数这套计数只为顶栏那两枚角标服务，角标随按钮一起去掉了，
     字段与取数函数（GraphQL 一次查三个数、REST 探针兜底）一并删除 ——
     以前每进一次仓库页就要多打一次 GraphQL，不显示的东西没必要再数。 */
  var state = { repo: null, starred: false, watching: false, watchMode: 'default', ref: null, tabX: Object.create(null), navTo: null };
  var TABX_KEY = 'repoTabX', tabxTimer = 0;
  /* 程序设置横向位置的痕迹。
   *
   * .tabs 在 CSS 里开了 scroll-behavior: smooth —— 那是给手指划的手感，
   * 但程序赋值走的也是这条平滑通道：设 scrollLeft 不是瞬间到位，而是起一段
   * 几百毫秒的动画。动画还没跑完，接口回来触发的第二次渲染就把这一排按钮
   * 整块重建（paint 里 host.innerHTML 是整块重写的），新元素从 0 重新开始 ——
   * 用户看到的就是「滚过去一半又弹回左边」。接口快时必现，慢时反而看不出来。
   * 而且动画期间 scroll 连着派发，中间值会被当成「用户滑到这儿」记进记忆。
   *
   * 所以：程序设置一律走 instant（临时关掉平滑），并在这段时间里把 scroll
   * 事件认成自己干的，不记进记忆、也不当成「用户改主意了」。 */
  var progScroll = -1, progTimer = 0;
  function setTabScroll(box, x) {
    var prev = box.style.scrollBehavior;
    box.style.scrollBehavior = 'auto';
    box.scrollLeft = x;
    progScroll = x;
    // 下一帧再放开：有的内核在 style 改回去的同一帧内仍按平滑处理
    requestAnimationFrame(function () { box.style.scrollBehavior = prev; });
    clearTimeout(progTimer);
    progTimer = setTimeout(function () { progScroll = -1; }, 400);
  }

  /** 记住位置：内存即时更新，落盘防抖 200ms（scroll 太密，不能每次都写） */
  function rememberTabX(full, x) {
    state.tabX[full] = x;
    clearTimeout(tabxTimer);
    tabxTimer = setTimeout(function () {
      try {
        var m = window.Store.getJSON(TABX_KEY, null) || {};
        m[full] = Math.round(x);
        // 只留最近 50 个仓库，别让这个映射无限涨
        var keys = Object.keys(m);
        if (keys.length > 50) keys.slice(0, keys.length - 50).forEach(function (k) { delete m[k]; });
        window.Store.setJSON(TABX_KEY, m);
      } catch (e) {
    }
    }, 200);
  }

  /** 读位置：内存优先，没有再回落到本地存储（应对 App 重启后内存已清空） */
  function readTabX(full) {
    if (typeof state.tabX[full] === 'number') return state.tabX[full];
    try {
      var m = window.Store.getJSON(TABX_KEY, null);
      if (m && typeof m[full] === 'number') return m[full];
    } catch (e) {
    }
    return 0;
  }

  /* ---------------- 入口 ---------------- */
  P.repo = {
    title: function (ctx) { return ctx.owner + '/' + ctx.repo; },
    subtitle: function (ctx) { return ctx.owner; },
    render: function (ctx, host) {
      var full = ctx.owner + '/' + ctx.repo;
      var tab = ctx.tab || 'code';
      var key = 'repo_' + full;
      var cached = window.App.cacheGet(key);

      /** 只认服务端刚返回的那份，避免用缓存里的旧对象画页面 */
      var latest = null;

      /* final：这一次是不是「最终」那次渲染。
       * 有缓存时页面会画两遍 —— 先拿缓存铺骨架，等接口回来再画一遍真的。
       * 而「用户刚点了哪个 tab」(state.navTo) 只够用一次：以前在第一遍的
       * requestAnimationFrame 里就把它清了，第二遍（真正呈现在眼前那次）
       * 已经不记得用户点的是谁，只能退回去按记忆位置摆 ——
       * 于是点了最右边的「发布」，它先滚过去，数据一到又弹回左边。
       * 现在只有最终那次才清。 */
      var paint = function (repo, final) {
        state.repo = repo;
        state.ref = ctx.ref || repo.default_branch;
        host.innerHTML = headHtml(repo, tab, ctx) + '<div id="tabbody">' + UI.skeleton(4) + '</div>';
        bindHead(host, repo, tab, ctx);
        restoreTabs(host, final);
        renderTab(tab, repo, ctx, UI.$('#tabbody', host), host);
        setupFab(tab, repo, ctx);
        refreshFlags(repo, host);
        // 渲染用的是这一份，设置页里的切换就拿它当基准
        if (tab === 'settings') latest = repo;
      };

      // 缓存只用来先铺个骨架，不当作最终状态（否则上次切换的结果不会体现）
      if (cached) { paint(Object.assign({}, cached), false); }
      else {
        host.innerHTML = '<div class="repo-head"><div class="skel" style="height:18px;width:55%;margin-bottom:8px"></div>' +
          '<div class="skel" style="height:14px;width:80%"></div></div><div id="tabbody">' + UI.skeleton(4) + '</div>';
      }
      // 渲染纪元：详情接口比用户的返回键慢是常事。响应落地时页面要是
      // 已经切走（回搜索、回列表），这里整份丢弃 —— paint 会把整个 #view
      // 重写成仓库页，把刚画好的新页面顶掉，屏幕就成了「顶栏一个页、
      // 内容另一个页」的缝合画面（见 Router.render 里 viewEpoch 的注释）。
      var epoch = window.Router.viewEpoch;
      return window.API.get('/repos/' + full, null, { cache: 300000, revalidate: true, dedupe: false }).then(function (r) {
        if (epoch !== window.Router.viewEpoch) return;
        if (!r.data || !r.data.full_name) throw new Error(window.I18n.t("仓库不存在或无访问权限"));
        window.App.cacheSet(key, r.data);
        paint(r.data, true);
      }).catch(function (e) {
        if (epoch !== window.Router.viewEpoch) return;
        host.innerHTML = UI.errorBox(e);
      });
    }
  };

  function headHtml(repo, tab, ctx) {
    var parts = repo.full_name.split('/');
    var isSub = ['issues', 'pulls', 'actions', 'releases', 'commits', 'contributors', 'branches', 'tags', 'settings', 'stargazers', 'watchers', 'forks'].indexOf(tab) >= 0;
    /* tab 栏上只有六个按钮（代码/议题/拉取请求/Actions/发布/更多）。
       从「更多」里进去的那些页面（提交记录、分支、标签、里程碑、贡献者、
       协作者、仓库设置、star/fork/关注名单）在这排按钮上没有自己的位置 ——
       以前拿子页名去比对按钮，一个都对不上，于是整排按钮没有一项是高亮的，
       看着像「我没选中任何东西」。它们都从「更多」来，就高亮「更多」。 */
    var activeTab = TAB_KEYS.indexOf(tab) >= 0 ? tab : (isSub ? 'more' : 'code');
    /* fork 来源：repo.parent 是「直接从谁 fork 的」，repo.source 是这条 fork 链的
       最初那个仓库。GitHub 的 GET /repos 只在 fork 上带这两个字段，
       且 parent 可能等于自己（改名/转移后的老 fork），所以要排掉自己。
       链接走站内路由（#/owner/name），不弹浏览器。 */
    var up = null;
    if (repo.fork) {
      var p1 = repo.parent || repo.source;
      if (p1 && p1.full_name && p1.full_name !== repo.full_name) up = p1;
    }
    return '<div class="repo-head">' +
      '<div class="repo-name">' + window.icon(repo.fork ? 'repo-forked' : 'repo', 16) +
      '<a class="owner" href="#/' + U.esc(parts[0]) + '">' + U.esc(parts[0]) + '</a>' +
      '<span class="slash">/</span><span class="name">' + U.esc(parts[1]) + '</span>' +
      (repo.private ? '<span class="chip" style="padding:0 6px">' + window.I18n.t('私有') + '</span>' : '') +
      (repo.archived ? '<span class="chip" style="padding:0 6px">' + window.I18n.t('已归档') + '</span>' : '') + '</div>' +
      (up ? '<div class="repo-forkline">' + window.icon('repo-forked', 13) +
        '<span>' + window.I18n.t('fork 自') + '</span>' +
        '<a href="#/' + U.esc(up.full_name) + '">' + U.esc(up.full_name) + '</a>' +
        (up.private ? '<span class="chip" style="padding:0 5px">' + window.I18n.t('私有') + '</span>' : '') +
        '</div>' : '') +
      (repo.description ? '<div class="repo-desc">' + U.esc(repo.description) + '</div>' : '') +
      /* 「关于」卡的内容整体上移到这条摘要里（用户要求的合并）：
         描述在顶上，接着是 topics、主页链接，再往后统计行把语言 / 许可证 /
         默认分支 / 更新时间一并带上 —— 信息还是那些信息，只是不再单独
         占一张卡、star/fork/关注也不再重复两遍。这些只在代码 tab 出现：
         议题 / PR / Actions 这些 tab 顶一坨标签纯粹是占地。 */
      (activeTab === 'code' && repo.topics && repo.topics.length ?
        '<div class="about-topics">' + repo.topics.map(function (t) {
          /* href 也过一遍 esc：& 在属性里该是 &amp;，原「关于」卡这里漏了 */
          return '<a class="chip" href="' + U.esc('#/search?q=' + encodeURIComponent('topic:' + t) + '&type=repositories') + '">' + U.esc(t) + '</a>';
        }).join('') + '</div>' : '') +
      (activeTab === 'code' && repo.homepage ? homepageLine(repo.homepage) : '') +
      '<div class="repo-stats">' +
      '<span data-act="stargazers">' + window.icon('star', 14) + U.num(repo.stargazers_count) + ' star</span>' +
      '<span data-act="forks">' + window.icon('repo-forked', 14) + U.num(repo.forks_count) + ' fork</span>' +
      '<span data-act="watchers">' + window.icon('eye', 14) + U.num(repo.subscribers_count) + ' ' + window.I18n.t('关注') + '</span>' +
      (repo.language ? '<span><i style="width:8px;height:8px;border-radius:50%;background:' + U.langColor(repo.language) + ';display:inline-block"></i>' + U.esc(repo.language) + '</span>' : '') +
      (repo.license && repo.license.spdx_id !== 'NOASSERTION' ? '<span>' + window.icon('law', 14) + U.esc(repo.license.spdx_id) + '</span>' : '') +
      (activeTab === 'code' && repo.default_branch ? '<span>' + window.icon('git-branch', 14) + '<span class="mono">' + U.esc(repo.default_branch) + '</span></span>' : '') +
      (activeTab === 'code' && (window.repoActivity ? window.repoActivity(repo) : (repo.pushed_at || repo.updated_at))
        ? '<span data-repo-activity>' + window.icon('history', 14) + window.I18n.t("更新于 ") +
          U.timeAgo(window.repoActivity ? window.repoActivity(repo) : (repo.pushed_at || repo.updated_at)) + '</span>' : '') +
      '</div>' +
      '<div class="repo-actions">' +
      '<button class="btn" id="btn-star">' + window.icon(state.starred ? 'star-fill' : 'star', 15) + '<span id="star-txt">Star</span></button>' +
      '<button class="btn" id="btn-watch"><span id="watch-ico">' + window.icon('eye', 15) + '</span><span id="watch-txt">' + window.I18n.t('关注') + '</span></button>' +
      /* Fork 按钮恒定：任何情况下都只创建 Fork，不随仓库类型变形。
         同步上游的入口在 Code tab 文件列表上方的状态条（见 syncForkBannerHtml）；
     该状态条只在确实落后上游时出现，已是最新或刚同步成功会自动消失。 */
      '<button class="btn" id="btn-fork">' + window.icon('repo-forked', 15) + 'Fork</button>' +
      '</div>' +
      '</div>' +
      '<div class="tabs" id="rtabs">' + TABS.map(function (t) {
        return '<button data-t="' + t.key + '" class="' + (activeTab === t.key ? 'active' : '') + '">' +
          window.icon(t.icon, 15) + '<span>' + window.I18n.t(t.label) + '</span></button>';
      }).join('') + '</div>';
  }

  function bindHead(host, repo, tab, ctx) {
    UI.$$('#rtabs button', host).forEach(function (b) {
      b.onclick = function () {
        var t = b.getAttribute('data-t');
        if (t === 'more') return moreMenu(repo);
        state.navTo = t;   // 主动导航：渲染时把这个 tab 滚进视野
        window.Router.go('/' + repo.full_name + (t === 'code' ? '' : '/' + (t === 'pulls' ? 'pulls' : t)));
      };
    });
    /* 记住用户把这一排拉到了哪（内存即时 + 落盘防抖）。
       用 passive 监听：不阻滞滚动，滚动中也不做重活（只读一个数字）。 */
    var rtabs = UI.$('#rtabs', host);
    if (rtabs) {
      rtabs.addEventListener('scroll', function () {
        var x = rtabs.scrollLeft;
        /* 自己刚设的那一下（含 ±2px 的取整误差）不算用户操作：
           既不能记进记忆（那是程序算出来的目标位，不是他滑到的地方），
           也不能当成「他改主意了」。 */
        if (progScroll >= 0 && Math.abs(x - progScroll) <= 2) return;
        /* 位置对不上 = 不是我们干的，是手指。窗口立刻作废，免得接下来
           一连串真实的滚动事件里，恰好有一下落在 ±2px 内被误吞。 */
        if (progScroll >= 0) { progScroll = -1; clearTimeout(progTimer); }
        /* 用户亲手滑了这一排：导航意图作废 —— 之后「他在哪儿」由他说的算，
           不再被下一次渲染拉回某个 tab 上。 */
        state.navTo = null;
        if (state.repo) rememberTabX(state.repo.full_name, x);
      }, { passive: true });
    }
    UI.$$('.repo-stats span[data-act]', host).forEach(function (s) {
      s.onclick = function () { window.Router.go('/' + repo.full_name + '/' + s.getAttribute('data-act')); };
    });
    UI.$('#btn-star', host).onclick = function () { toggleStar(repo, host); };
    UI.$('#btn-watch', host).onclick = function () { watchMenu(repo, host); };
    UI.$('#btn-fork', host).onclick = function () { doFork(repo); };
  }

  /**
   * 恢复 tab 栏的横向滚动位置。
   *
   * 两个目标：
   *  1. 用户上次拉到哪，这次还在哪 —— 省掉「每次都重新拉到最后」；
   *  2. 当前高亮的那一项必须看得见。从「更多」菜单点进发布/贡献者/设置后回到
   *     仓库页，高亮项在很右边，如果还停在最左，用户会以为点没生效。
   *
   * 跑两遍是有意的：innerHTML 刚落地时宽度还没算稳，同步跑一次先到位，
   * 下一帧再对一次，避免布局撑开后被夹回去。
   */
  function restoreTabs(host, final) {
    var box = UI.$('#rtabs', host);
    if (!box || !state.repo) return;
    var full = state.repo.full_name;
    var apply = function () {
      /* ⓪ 高亮落在「代码」：把这一排拉回最左。

         「代码」是这一排的第一个按钮，它要是在视野外，用户看到的就是
         「页面确实回到代码了，可那一排还停在后面」—— 高亮看不见，
         像没生效。什么时候会这样？

           · 从「发布」「更多」按返回回到代码：位置记忆还记着右边
             （用户上次为了够到「发布」拉过去的），而返回不是点击，
             navTo 是空的，于是下面 ② 会照着记忆原样恢复到右边；
           · 任何其它「人已经在代码 tab」的渲染。

         所以只要高亮是代码，就无条件归零，并把记忆一起清掉 ——
         不然下次再回来又被记忆拽到右边。

         只认代码 tab：在「发布」「议题」上刷新，位置照旧不动
         （那是「刷新后位置不跑」，另一条需求，不能一起改没）。 */
      var first = UI.$('#rtabs button.active', host);
      if (first && first.getAttribute('data-t') === 'code') {
        setTabScroll(box, 0);
        rememberTabX(full, 0);
        return;
      }
      /* ① 主动点了某个 tab：把它滚进视野。这是导航不是刷新 ——
            点哪个就该看见哪个，此时记忆位置让位。 */
      if (state.navTo) {
        var btn = UI.$('#rtabs button[data-t="' + state.navTo + '"]', host);
        if (btn) { ensureTabVisible(box, btn, true); return; }
        /* 从「更多」里选的页面在栏上没有自己的按钮（提交记录、分支…）——
           退一步让高亮的那枚「更多」露出来，别停在原地让人以为没点上。 */
        var nav = UI.$('#rtabs button.active', host);
        if (nav) { ensureTabVisible(box, nav, true); return; }
      }
      /* ② 否则：有记忆就原样恢复，一步都不挪。
            这里是「刷新后位置不动」的关键 —— 不能因为高亮项（比如最左的
            「代码」）不在视野里就把它拉回去，那正是「刷新一下又跑了」。
            用户自己滑到哪儿，就是哪儿。 */
      var remembered = readTabX(full);
      if (remembered > 0) { setTabScroll(box, remembered); return; }
      /* ③ 首次进这个仓库、还没有记忆：让高亮项露出来 */
      var active = UI.$('#rtabs button.active', host);
      if (active) ensureTabVisible(box, active, true);
    };
    apply();
    /* navTo 只在最终那次渲染后才清 —— 见上面 paint(repo, final) 的注释：
       先铺骨架再画真的这两遍，都得记得用户点的是哪个 tab。 */
    requestAnimationFrame(function () { apply(); if (final) state.navTo = null; });
  }

  /** 把 el 滚进 box 的可视范围；center=true 时居中，否则只做最小移动 */
  function ensureTabVisible(box, el, center) {
    var l = el.offsetLeft, r = l + el.offsetWidth;
    var vl = box.scrollLeft, vr = vl + box.clientWidth;
    var max = Math.max(0, box.scrollWidth - box.clientWidth);
    if (l >= vl && r <= vr) return;
    var target = center
      ? Math.max(0, l - (box.clientWidth - el.offsetWidth) / 2)
      : (l < vl ? l - 12 : r - box.clientWidth + 12);
    setTabScroll(box, Math.max(0, Math.min(target, max)));
  }

  function refreshFlags(repo, host) {
    if (!window.Session.isLogin) return;
    /* 这两个请求原来是 cache: 0 —— 每进一次仓库页都各发一次，跟页面的
     * 内容请求、跟翻译请求一起抢那 8 个原生网络线程。
     * 给 30 秒缓存：这两个标志（是否已 Star / 是否关注）不会自己变，
     * 用户亲手点了也有本地状态顶上（见 toggleStar / applyWatch），
     * 30 秒内看到旧值的概率极低，省下的是每次进详情页的两个来回。 */
    window.API.get('/user/starred/' + repo.full_name, null, { cache: 30000 }).then(function () {
      state.starred = true; paintFlags(host);
    }).catch(function (e) { state.starred = !(e.status === 404); paintFlags(host); });
    window.API.get('/repos/' + repo.full_name + '/subscription', null, { cache: 30000 }).then(function (r) {
      state.watchMode = watchModeFrom(r.data, repo.full_name);
      state.watching = state.watchMode === 'all';
      paintFlags(host);
    }).catch(function () { state.watchMode = 'default'; state.watching = false; paintFlags(host); });
  }
  /* 订阅记录 → 菜单里的三种状态。
   * ignored 优先级高于 subscribed：忽略时 GitHub 回的也是 subscribed:false +
   * ignored:true，两者同时为 true 的组合服务端不会给。没有记录（404）＝默认，
   * 也就是「参与和 @ 提及」—— 这不是「没设置」，而是一种确定的行为。
   *
   * 第三档「仅发布」已按用户要求移除：服务端只有「订阅 / 忽略」，那一档是本机
   * 偏好 + 通知页前端过滤凑出来的「假状态」—— 邮件与推送仍按全部活动，界面上
   * 却声称只收发布，跟真实行为对不上。现在订阅就是「全部活动」，只有两档。 */
  function watchModeFrom(d) {
    if (!d) return 'default';
    if (d.ignored) return 'ignore';
    if (d.subscribed) return 'all';
    return 'default';
  }
  function paintFlags(host) {
    host = host || document;    /* 从别的页面（收藏夹面板）取消 Star 时没有 host，按 id 全局找 */
    var st = UI.$('#star-txt', host), wt = UI.$('#watch-txt', host), wi = UI.$('#watch-ico', host);
    /* 星星图标也要换：以前只改文字，取消后按钮还亮着实心星，看着像没取消掉 */
    var sb = UI.$('#btn-star', host);
    if (sb && st) sb.innerHTML = window.icon(state.starred ? 'star-fill' : 'star', 15) +
      '<span id="star-txt">' + (state.starred ? window.I18n.t('已 Star') : 'Star') + '</span>';
    if (st) st.textContent = state.starred ? window.I18n.t('已 Star') : 'Star';
    if (wt) wt.textContent = state.watchMode === 'all' ? window.I18n.t('已关注')
      : state.watchMode === 'ignore' ? window.I18n.t('已忽略') : window.I18n.t('关注');
    if (wi) wi.innerHTML = window.icon(state.watchMode === 'ignore' ? 'eye-closed' : 'eye', 15);
  }
  /**
   * Star / 关注成功后：把「最近有动静」这行和列表缓存一起更新。
   *
   * 实测 GitHub：star/unstar/watch 都会把 updated_at 刷成当前时间，
   * 但 pushed_at 不变。首页时间取 max(pushed, updated)，所以这里
   * 乐观改掉本地 updated_at，再清掉列表与仓库详情的缓存 ——
   * 回到首页立刻重新拉，看到「刚刚」并排到最前，不用等 30 秒缓存过期。
   */
  function touchRepoActivity(repo, host) {
    if (!repo) return;
    repo.updated_at = new Date().toISOString();
    try { if (window.API && window.API.clearCache) {
      window.API.clearCache('/user/repos');
      window.API.clearCache('/repos/' + repo.full_name);
    } } catch (e) { }
    var el = host && UI.$('[data-repo-activity]', host);
    if (el && window.repoActivity) {
      el.innerHTML = window.icon('history', 14) + window.I18n.t("更新于 ") +
        U.timeAgo(window.repoActivity(repo));
    }
  }

  /**
   * Star 按钮＝收藏按钮。
   *
   * 点下去分两条路：
   *  - 还没 Star：先 Star，成功了直接把「收藏夹」面板弹出来 —— 网页版和
   *    官方客户端里 Star 之后就问「要放进哪个列表」，这里一步到位，
   *    省掉「先 Star、再去更多菜单里找加入列表」；
   *  - 已经 Star：取消 Star，并把它从所有列表和收藏名单里摘掉。只取消
   *    Star 却留在列表里，会留下「列表里躺着一个仓库、点进去显示未 Star」
   *    的怪状态 —— 收藏夹和 Star 在用户眼里是同一件事。
   *
   * 取消那一段抽成 unstar()，因为「收藏夹面板把勾全点掉」也要走同一条路。
   */
  /**
   * 取消 Star 的唯一实现：DELETE + 从所有收藏夹列表摘干净。
   *
   * 两处入口共用它 —— 仓库页的星按钮，以及「加入收藏夹」面板里把勾全点掉时
   * 的自动取消。以前只有按钮里有这段，别处想取消 Star 只能自己再抄一遍，
   * 抄出来的版本迟早和按钮不一致。
   *
   * host 可以不传（从别的页面调）：不传就只动数据、发提示，不画按钮。
   */
  function unstar(repo, host, msg) {
    var full = repo.full_name;
    return window.API.del('/user/starred/' + full).then(function () {
      if (!state.repo || state.repo.full_name === full) { state.starred = false; paintFlags(host); }
      repo.stargazers_count = Math.max(0, (repo.stargazers_count || 0) - 1);
      /* 顺手从收藏夹摘干净；摘到东西就说清楚，别让人以为只是取消了 Star */
      var removed = 0;
      try { if (window.StarLists && window.StarLists.purge) removed = window.StarLists.purge(full); } catch (e) { }
      if (host) touchRepoActivity(repo, host);
      /* msg 由调用方给：从收藏夹面板过来时，那句「并已移出收藏夹」是这一动作
         的直接后果，purge 却已经数不到东西了（勾是自己点的），所以由它自己说 */
      UI.toast(msg || (removed
        ? window.I18n.t('已取消 Star，并从收藏夹移除')
        : window.I18n.t('已取消 Star')));
      return true;
    }).catch(function (e) {
      /* 本来就没 Star 过（404）也算取消成功 —— 从收藏夹面板过来的场景里，
         这个仓库可能压根没 Star 过，那就别报「操作失败」吓人 */
      if (e && (e.status === 404 || e.notFound)) {
        if (!state.repo || state.repo.full_name === full) { state.starred = false; paintFlags(host); }
        if (host) UI.toast(window.I18n.t('已取消 Star'));
        return true;
      }
      UI.toast(window.I18n.t('操作失败：') + e.message);
      throw e;
    });
  }

  function toggleStar(repo, host) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    var full = repo.full_name;
    if (!state.starred) {
      window.API.put('/user/starred/' + full, {}).then(function () {
        state.starred = true; paintFlags(host);
        repo.stargazers_count = (repo.stargazers_count || 0) + 1;
        touchRepoActivity(repo, host);
        UI.toast(window.I18n.t('已 Star'));
        /* 星标之后紧接着问「放进哪个收藏夹」，勾选本身就是「加入收藏夹」，
           所以这一声提示只说 Star，别抢在用户勾选之前宣布结果 */
        if (window.StarLists && window.StarLists.picker) window.StarLists.picker(repo);
      }).catch(function (e) { UI.toast(window.I18n.t('操作失败：') + e.message); });
      return;
    }
    unstar(repo, host);
  }

  /* 给别的页面用（收藏夹面板勾选清空时自动取消 Star） */
  window.RepoStar = { unstar: unstar };
  /**
   * 关注菜单 —— 对齐网页版 Watch 按钮的下拉菜单。
   *
   * 网页版那枚按钮其实是个「状态选择器」，四种状态各对应一个 REST 动作：
   *   参与和 @ 提及（默认）→ DELETE /repos/{o}/{r}/subscription
   *   全部活动             → PUT   {subscribed:true, ignored:false}
   *   忽略                 → PUT   {subscribed:false, ignored:true}
   *   自定义               → 逐事件勾选，REST 做不到，只能去网页版
   * 以前这里只有一个 toggle，点一下就在「关注 / 取消关注」之间跳，
   * 「不想收通知但也不想完全静音」这类需求没有出口。
   *
   * ⚠️ 取消关注必须用 DELETE。以前用过 `PUT {subscribed:false}` —— 那是个
   * **假动作**：GitHub 回 200，服务端状态却没变（复查仍是 subscribed:true），
   * 于是按钮先本地变成「关注」，30 秒缓存过期后又弹回「已关注」。
   */
  function watchMenu(repo, host) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    var cur = state.watchMode;
    UI.menu(window.I18n.t('关注通知'), [
      {
        icon: 'bell', label: window.I18n.t('参与和 @提及'), key: 'default', active: cur === 'default',
        desc: window.I18n.t('默认。只接收你参与、被 @ 或被指派的通知')
      },
      {
        icon: 'bell-fill', label: window.I18n.t('全部活动'), key: 'all', active: cur === 'all',
        desc: window.I18n.t('议题、拉取请求、发布、讨论的每次动静都通知')
      },
      {
        icon: 'eye-closed', label: window.I18n.t('忽略'), key: 'ignore', active: cur === 'ignore',
        desc: window.I18n.t('完全不通知，也不再出现在你的关注列表里')
      },
      '-',
      {
        icon: 'checklist', label: window.I18n.t('自定义…'), key: 'custom',
        desc: window.I18n.t('逐项挑选议题、拉取请求、发布等事件，需在网页版设置')
      }
    ]).then(function (k) {
      if (!k) return;
      if (k === 'custom') return openSubscriptionPage(repo);
      if (k === cur) return;          // 点的就是当前状态，不发多余请求
      applyWatch(repo, host, k);
    });
  }

  /**
   * 顶部信息区那一行「网站」链接。
   *
   * 指向站内就**留在应用里**：不少仓库把 homepage 填成自己的 GitHub Pages 之外的
   * 另一个仓库页 / 某个 issue / 某个文件，按链出去再让用户自己找回来很别扭。
   * 判定只做一层：`GhLink.parse` 能给出内部路由的（仓库、文件、目录、issue、PR、
   * 用户、gist…），就渲染成 `#/...` 让路由接管；给不出（App 没有那一页，或是
   * 外站）才保留 `target="_blank"` 交给系统，顺带享受统一的确认弹窗。
   */
  function homepageLine(home) {
    var url = String(home);
    var r = null;
    try { r = window.GhLink && window.GhLink.parse(url); } catch (e) { }
    var inApp = !!(r && r.kind === 'route' && r.path);
    return '<div class="about-link">' + window.icon('link', 15) +
      (inApp
        ? '<a href="#' + U.esc(r.path) + '" title="' + U.esc(url) + '">' +
          U.esc(url.replace(/^https?:\/\//, '')) + '</a>'
        : '<a href="' + U.esc(url) + '" target="_blank" rel="noopener" title="' + U.esc(url) + '">' +
          U.esc(url.replace(/^https?:\/\//, '')) + '</a>') +
      '</div>';
  }

  function openSubscriptionPage(repo) {
    var url = 'https://github.com/' + repo.full_name + '/subscription';
    return window.openWeb(url);
    window.open(url, '_blank');
  }

  /* 把订阅改成指定状态。PUT 会回完整的订阅对象，DELETE 回 204 ——
   * 两种都用返回值校准本地状态，不靠「我刚点了所以应该成功」的猜。 */
  function applyWatch(repo, host, mode) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    var full = repo.full_name;
    var call = mode === 'all'
      ? window.API.put('/repos/' + full + '/subscription', { subscribed: true, ignored: false })
      : mode === 'ignore'
        ? window.API.put('/repos/' + full + '/subscription', { subscribed: false, ignored: true })
        : window.API.del('/repos/' + full + '/subscription');
    call.then(function (r) {
      var before = state.watchMode;
      /* PUT 回订阅对象（subscribed / ignored），DELETE 回 204 无 body。
       * 有对象就以服务端为准，没有就按这次请求的目标记。 */
      var data = r && r.data;
      var usable = data && typeof data === 'object' && ('subscribed' in data || 'ignored' in data);
      var srvMode = usable ? watchModeFrom(data) : mode;
      state.watchMode = srvMode;
      state.watching = state.watchMode === 'all';
      if (window.API.clearCache) window.API.clearCache('/repos/' + full + '/subscription');
      /* 订阅者数只统计「全部活动」的人：忽略 / 默认都不算。
       * 头部那行数字要跟着重画，否则按钮变了、数字还停在旧值。 */
      var was = before === 'all';
      var now = state.watchMode === 'all';
      if (was !== now) {
        repo.subscribers_count = Math.max(0, (repo.subscribers_count || 0) + (now ? 1 : -1));
        var wc = host && UI.$('.repo-stats span[data-act=watchers]', host);
        if (wc) wc.innerHTML = window.icon('eye', 14) + U.num(repo.subscribers_count) + ' ' + window.I18n.t('关注');
      }
      paintFlags(host);
      touchRepoActivity(repo, host);
      UI.toast(state.watchMode === 'all' ? window.I18n.t('已关注全部活动')
        : state.watchMode === 'ignore' ? window.I18n.t('已忽略该仓库的通知')
          : window.I18n.t('已取消关注'));
    }).catch(function (e) {
      /* 已经没有订阅记录时 DELETE 可能回 404，这也算取消成功 */
      if (mode === 'default' && e && (e.status === 404 || e.notFound)) {
        state.watchMode = 'default'; state.watching = false; paintFlags(host);
        UI.toast(window.I18n.t('已取消关注')); return;
      }
      UI.toast(window.I18n.t('操作失败：') + e.message);
    });
  }
  /*
   * fork 是**异步**的：POST 返回 202 只表示「排队了」，仓库往往还没建好。
   * 所以拿到 full_name 后要轮询确认它真的能访问 —— 直接跳转的话，
   * 用户会落到 404 页面，或者回到首页列表里还看不到它。
   *
   * 最多等 12 秒左右（6 次 × 2 秒）；超时不报错，照常跳转，
   * 因为 fork 在后台仍会完成，只是慢一点。
   */
  function waitForkReady(fullName, tries) {
    tries = tries || 0;
    if (tries >= 6) return Promise.resolve(false);
    return window.API.get('/repos/' + fullName, null, { dedupe: false, cache: 0 })
      .then(function (r) { return !!(r && r.data && r.data.full_name); })
      .catch(function () { return false; })
      .then(function (ok) {
        if (ok) return true;
        return new Promise(function (res) {
          setTimeout(function () { res(waitForkReady(fullName, tries + 1)); }, 2000);
        });
      });
  }

  /* ================= Sync fork（Code tab 状态条触发的动作） ===============
   *
   * GitHub 官网的「Sync fork → 更新分支」走的就是 REST 的
   *   POST /repos/{owner}/{repo}/merge-upstream   body: { branch }
   * 它会把上游默认分支快进 / 合并进 fork 的对应分支，**不删除 fork 自己的提交**。
   * 只有 GitHub 原生 fork（repo.fork + repo.parent）才有这个能力。
   *
   * 状态条只在「确实落后上游」时出现：已是最新、或刚刚同步成功，都会自动
   * 消失（见 syncForkJustSynced / bindSyncForkBanner）。
   */

  /* 刚同步成功过的仓库 -> 时间戳。5 分钟内不再渲染状态条，
     防 GitHub compare 端点的短暂最终一致延迟让条闪回来。 */
  var syncForkHiddenAt = Object.create(null);
  var SYNC_FORK_HIDE_MS = 5 * 60 * 1000;

  function syncForkJustSynced(repo) {
    var t = syncForkHiddenAt[repo && repo.full_name];
    return !!t && (Date.now() - t < SYNC_FORK_HIDE_MS);
  }

  /** 把状态条整个移除（不是隐藏）：已是最新时不该留占位空框。 */
  function hideSyncForkBanner(box) {
    var b = UI.$('#sync-fork-banner', box || document);
    if (b && b.parentNode) b.parentNode.removeChild(b);
  }

  /** 返回同步所需信息，不是「自己的可写 fork」就返回 null。 */
  function syncForkInfo(repo) {
    if (!window.Session.isLogin) return null;
    if (!repo || !repo.fork || !repo.parent || !repo.parent.full_name) return null;
    if (!canPush(repo)) return null;
    return {
      up: repo.parent.full_name,
      upBranch: repo.parent.default_branch || repo.default_branch || 'main',
      branch: repo.default_branch || 'main'
    };
  }

  /** 跨仓库 compare：base=上游，head=fork；behind_by 就是落后上游的提交数。 */
  function forkComparePath(repo, info) {
    var up = info.up.split('/'), me = repo.full_name.split('/');
    return '/repos/' + repo.full_name + '/compare/' +
      up[0] + ':' + info.upBranch + '...' + me[0] + ':' + info.branch;
  }

  function doSyncFork(repo, info) {
    /* 先比一次进度，失败也照样能同步（只是不显示「落后 N 个」）。 */
    UI.loading(true);
    var cmp = window.API.get(forkComparePath(repo, info), null, { cache: 30000 })
      .then(function (r) { return (r && r.data) || {}; })
      .catch(function () { return {}; });
    cmp.then(function (c) {
      UI.loading(false);
      var behind = (typeof c.behind_by === 'number') ? c.behind_by : null;
      var desc = window.I18n.t('从上游 ') + info.up + window.I18n.t(' 同步到 ') +
        repo.full_name + window.I18n.t(' 的 ') + info.branch + window.I18n.t(' 分支。') +
        (behind === null ? window.I18n.t('正在比对上游进度；')
          : behind > 0 ? window.I18n.t('当前落后上游 ') + behind + window.I18n.t(' 个提交；')
          : window.I18n.t('当前分支已是最新；')) +
        window.I18n.t('同步会在你的 fork 上生成一次合并提交，不会删除你自己的提交。');
      return UI.confirm(window.I18n.t('同步上游'), desc, window.I18n.t('同步上游'))
        .then(function (ok) {
          if (!ok) return;
          UI.loading(true);
          return window.API.post('/repos/' + repo.full_name + '/merge-upstream',
            { branch: info.branch })
            .then(function () {
              UI.loading(false);
              /* 同步成功：状态条当场消失，并记 5 分钟抑制，
                 免得 compare 端点慢半拍又把「落后 N 个」弹回来。 */
              syncForkHiddenAt[repo.full_name] = Date.now();
              try { window.API.clearCache(forkComparePath(repo, info)); } catch (e) {
     }
              try { window.API.clearCache('/repos/' + repo.full_name); } catch (e) {
     }
              hideSyncForkBanner();
              UI.toast(window.I18n.t('已同步上游'));
              window.Router.reload();
            })
            .catch(function (e) {
              UI.loading(false);
              var st = e && e.status;
              var tip = st === 409
                ? window.I18n.t('上游改动与你的提交冲突，请到网页端 Sync fork 按提示开 PR 解决；本按钮不会丢弃你的提交。')
                : st === 403
                ? window.I18n.t('令牌权限不足（需要 Contents 读写；上游若改动了 .github/workflows，还需 Workflows 读写），或分支受保护。')
                : (st === 422 || st === 404)
                ? window.I18n.t('GitHub 不认这是原生 Fork（可能是手动 clone 后导入的仓库），没有上游可同步。')
                : ((e && e.message) || window.I18n.t('同步失败'));
              UI.toast(window.I18n.t('同步失败：') + tip);
            });
        });
    }).catch(function (e) {
      UI.loading(false);
      UI.toast(window.I18n.t('同步失败：') + ((e && e.message) || ''));
    });
  }

  /* Code tab 文件列表上方的「落后上游」状态条：同步上游的唯一入口。
     Fork 按钮保持恒定，不参与这个功能。只在「自己的可写原生 fork」上出现。
     默认 display:none —— 只有 compare 明确说「落后 N 个提交」才由
     bindSyncForkBanner 切成 flex；已是最新 / 查询失败 / 刚同步成功一律移除。 */
  function syncForkBannerHtml(repo) {
    if (!syncForkInfo(repo)) return '';
    return '<div id="sync-fork-banner" style="margin:10px 12px;padding:10px 12px;' +
      'border:1px dashed var(--accent);border-radius:8px;background:var(--accent-subtle);' +
      'align-items:center;justify-content:space-between;gap:10px;font-size:13px;display:none">' +
      '<span>' + window.icon('sync', 14) +
      window.I18n.t('<span id="sync-fork-text">正在比对上游进度…</span></span>') +
      window.I18n.t('<button class="btn sm" id="btn-sync-upstream">同步上游</button>') +
      '</div>';
  }

  function bindSyncForkBanner(repo, box) {
    var banner = UI.$('#sync-fork-banner', box);
    if (!banner) return;
    var info = syncForkInfo(repo);
    /* 不是可写原生 fork，或这 5 分钟内刚同步过：整条移除，不查接口。 */
    if (!info || syncForkJustSynced(repo)) { hideSyncForkBanner(box); return; }
    var btn = UI.$('#btn-sync-upstream', box);
    if (btn) btn.onclick = function () { doSyncFork(repo, info); };
    var txt = UI.$('#sync-fork-text', box);
    window.API.get(forkComparePath(repo, info), null, { cache: 30000 })
      .then(function (r) {
        var n = r && r.data && typeof r.data.behind_by === 'number' ? r.data.behind_by : null;
        /* 已是最新（behind_by=0）或查不到进度：整条消失，不留空框。 */
        if (n === null || n === 0) { hideSyncForkBanner(box); return; }
        if (txt) txt.textContent = window.I18n.t('此分支落后上游 ') + n + window.I18n.t(' 个提交');
        banner.style.display = 'flex';
      })
      .catch(function () { hideSyncForkBanner(box); });
  }

  function doFork(repo) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    UI.confirm(window.I18n.t("Fork 仓库"), window.I18n.t("将在你的账号下创建 ") + repo.full_name + window.I18n.t(" 的副本。"), 'Fork').then(function (ok) {
      if (!ok) return;
      UI.loading(true);
      window.API.post('/repos/' + repo.full_name + '/forks', {}).then(function (r) {
        var full = r && r.data && r.data.full_name;
        if (!full) { UI.loading(false); UI.toast(window.I18n.t('Fork 成功')); return; }

        /*
          fork 出来的新仓库会立刻出现在 /user/repos 里，而那个请求带 30 秒
          内存缓存。不清掉的话用户回首页看到的还是 fork 之前那份列表 ——
          「Fork 成功」和「我的仓库里没有」就同时对上了，看着像 fork 丢了。
        */
        try { window.API.clearCache('/user/repos'); } catch (e) {
     try { window.API.clearCache(); } catch (e2) {} }

        return waitForkReady(full).then(function (ready) {
          UI.loading(false);
          UI.toast(ready ? window.I18n.t('Fork 成功') : window.I18n.t("Fork 成功，仓库还在准备中"));
          window.Router.go('/' + full);
        });
      }).catch(function (e) {
        UI.loading(false);
        /*
          已经 fork 过再点会返回 422（Name already exists），
          这不是失败 —— 副本本来就在，直接带过去。
        */
        if (e && (e.status === 422)) {
          UI.toast(window.I18n.t("你已 fork 过此仓库"));
          if (window.Session.user) {
            var nm = window.Session.user.login + '/' + repo.name;
            try { window.API.clearCache('/user/repos'); } catch (e2) {}
            return window.Router.go('/' + nm);
          }
          return;
        }
        UI.toast(window.I18n.t("Fork 失败：") + e.message);
      });
    });
  }

  function moreMenu(repo) {
    UI.menu(window.I18n.t('更多'), [
      { icon: 'issue-opened', label: window.I18n.t('议题'), key: 'issues' },
      { icon: 'git-pull-request', label: window.I18n.t('拉取请求'), key: 'pulls' },
      { icon: 'comment-discussion', label: window.I18n.t('讨论'), key: 'discussions' },
      '-',
      { icon: 'graph', label: window.I18n.t('仓库分析'), key: 'analytics' },
      '-',
      { icon: 'git-commit', label: window.I18n.t("提交记录"), key: 'commits' },
      { icon: 'people', label: window.I18n.t('贡献者'), key: 'contributors' },
      { icon: 'git-branch', label: window.I18n.t('分支与标签管理'), key: 'refsManage' },
      { icon: 'milestone', label: window.I18n.t('里程碑'), key: 'milestones' },
      { icon: 'people', label: window.I18n.t('协作者'), key: 'collaborators' },
      { icon: 'star', label: window.I18n.t('加入收藏夹'), key: 'starlists' },
      { icon: 'gear', label: window.I18n.t("仓库设置"), key: 'settings' },
      '-',
      { icon: 'link-external', label: window.I18n.t('在浏览器打开'), key: 'web' },
      { icon: 'share-android', label: window.I18n.t("分享仓库"), key: 'share' }
    ]).then(function (k) {
      if (!k) return;
      if (k === 'web') return window.openWeb(repo.html_url);
      if (k === 'share') return window.NativeBridge && NativeBridge.share ? NativeBridge.share(repo.html_url, repo.full_name) : UI.copy(repo.html_url, window.I18n.t('链接已复制'));
      if (k === 'analytics') return analyticsMenu(repo);
      if (k === 'starlists') return window.StarLists ? window.StarLists.picker(repo) : UI.toast(window.I18n.t("列表功能加载失败"));
      /* 分支 / 标签的「列表」页签撤掉了，改由这个管理面板统一入口
         （新建、删除分支和标签都在这儿），所以它不是一个路由跳转 */
      if (k === 'refsManage') {
        if (window.RepoTools) window.RepoTools.refsManage(repo);
        else UI.toast(window.I18n.t("分析功能加载失败"));
        return;
      }
      state.navTo = k;   // 从「更多」里选的也是主动导航，同理滚进视野
      window.Router.go('/' + repo.full_name + '/' + k);
    });
  }

  /**
   * 仓库分析面板（流量 / 统计 / 社区健康度 / Pages）。
   *
   * 原来这四项钉在仓库设置页里，一个页面堆了八块、要滚很久才到底；
   * 按用户要求把它们从设置页整块摘出，改从顶栏「更多」进 —— 设置页只留
   * 真正会被改动的项（可见性、协作者、分支安全、归档删除），分析归「看看数据」。
   *
   * 四项各开各的面板，仍走 repo-tools.js 里现成的 RepoTools.*，
   * 不复制实现，只是一层入口。
   */
  function analyticsMenu(repo) {
    var X = window.RepoTools;
    var rows = [
      ['traffic', 'graph', window.I18n.t('流量分析'), window.I18n.t('最近 14 天的浏览、克隆、来源站点与热门页面')],
      ['stats', 'pulse', window.I18n.t('仓库统计'), window.I18n.t('每周提交、提交时段分布、贡献者排行')],
      ['community', 'people', window.I18n.t('社区健康度'), window.I18n.t('README / 许可证 / 贡献指南等必备文件齐全度')],
      ['pages', 'globe', 'GitHub Pages', window.I18n.t('站点地址、发布来源与最近构建')],
      /* 原来挂在设置页「分支与安全」里。它读的是规则本身，属于「看看仓库
         现在是什么状况」，跟协作者、归档那种要动手改的设置不是一回事 */
      ['protection', 'shield', window.I18n.t('分支保护 / 规则集'), window.I18n.t('查看受保护分支的具体规则与 Rulesets')]
    ];
    if (!X) {
      UI.toast(window.I18n.t("分析功能加载失败"));
      return;
    }
    UI.sheet({
      title: window.I18n.t('仓库分析'),
      icon: 'graph',
      body: '<div class="card" style="padding:6px">' + rows.map(function (r) {
        return '<button class="list-row" data-x="' + r[0] + '">' + window.icon(r[1], 15) +
          '<span class="row-main"><span class="row-title">' + U.esc(r[2]) + '</span>' +
          '<span class="row-desc">' + U.esc(r[3]) + '</span></span>' +
          window.icon('chevron-right', 16) + '</button>';
      }).join('') + '</div>',
      onMount: function () {
        var root = document.getElementById('sheet-root');
        if (!root) return;
        UI.$$('[data-x]', root).forEach(function (b) {
          b.onclick = function () {
            var k = b.getAttribute('data-x');
            /* 先收面板再开下一个：两层 sheet 叠着，返回键会先关上层，
               看着像「点了没反应」 */
            UI.closeSheet();
            if (k === 'traffic') X.traffic(repo);
            else if (k === 'stats') X.stats(repo);
            else if (k === 'community') X.community(repo);
            else if (k === 'protection') X.protection(repo);
            else X.pages(repo);
          };
        });
      }
    });
  }

  function setupFab(tab, repo, ctx) {
    var fab = document.getElementById('fab');
    if (tab === 'issues') {
      fab.hidden = false; fab.innerHTML = window.icon('plus', 24);
      fab.onclick = function () { newIssue(repo); };
    } else if (tab === 'releases') {
      // 有写权限才显示发布按钮
      var can = canPush(repo);
      fab.hidden = !can;
      if (can) {
        fab.innerHTML = window.icon('tag', 22);
        fab.onclick = function () { newRelease(repo); };
      }
    } else if (tab === 'pulls') {
      fab.hidden = false; fab.innerHTML = window.icon('git-compare', 22);
      fab.onclick = function () { newPullRequest(repo); };
    } else {
      fab.hidden = true;
    }
  }

  /* ---------------- Tab 分发 ---------------- */
  function renderTab(tab, repo, ctx, box, host) {
    switch (tab) {
      case 'issues': return tabIssues(repo, ctx, box);
      case 'pulls': return tabPulls(repo, ctx, box);
      case 'discussions': return tabDiscussions(repo, ctx, box);
      case 'actions': return tabActions(repo, ctx, box);
      case 'releases': return tabReleases(repo, ctx, box);
      case 'commits': return tabCommits(repo, ctx, box);
      case 'contributors': return tabContributors(repo, ctx, box);
      case 'branches': return tabRefs(repo, ctx, box, 'branches');
      case 'tags': return tabRefs(repo, ctx, box, 'tags');
      case 'stargazers': return tabPeople(repo, ctx, box, 'stargazers', window.I18n.t("Star 的人"));
      case 'watchers': return tabPeople(repo, ctx, box, 'subscribers', window.I18n.t("关注者"));
      case 'forks': return tabForks(repo, ctx, box);
      case 'milestones': return tabMilestones(repo, ctx, box);
      case 'settings': return tabSettings(repo, ctx, box);
      case 'collaborators': return tabCollaborators(repo, ctx, box);
      default: return tabCode(repo, ctx, box);
    }
  }

  /* ============ 讨论（gh discussions，只读） ============ */

  /**
   * 讨论列表 / 单条详情。
   *
   * GitHub 的 Discussions 有自己的 REST 接口（/repos/{o}/{r}/discussions），
   * 不复用议题那一套：编号、回复层级、是否已采纳答案都不一样。
   * 这里只做「看」——发帖要 GraphQL mutation，留给网页端（面板里给了出口）。
   * 接口不给权限（404/403，常见于企业版或未开讨论的仓库）时就地说明并给外链。
   */
  function tabDiscussions(repo, ctx, box) {
    var full = repo.full_name;
    if (ctx.number) return discussionDetail(repo, ctx, box);

    box.innerHTML = '<div id="dslist">' + window.UI.skeleton(4) + '</div>';
    var host = UI.$('#dslist', box);
    window.API.get('/repos/' + full + '/discussions', { per_page: 30 }, { cache: 60000 }).then(function (r) {
      var list = r.data || [];
      if (!list.length) {
        host.innerHTML = window.UI.empty('comment-discussion', window.I18n.t('还没有讨论'),
          window.I18n.t('这个仓库没有开启讨论，或暂时没人发帖'));
        return;
      }
      host.innerHTML = '<div class="card" style="padding:6px">' + list.map(function (d) {
        return '<button class="list-row" data-n="' + d.number + '">' +
          '<span style="flex:none;margin-top:2px">' + window.icon(d.answer_chosen_at ? 'check-circle-fill' : 'comment-discussion', 16) + '</span>' +
          '<span class="row-main"><span class="row-title">' + U.esc(d.title || '') + '</span>' +
          '<span class="row-desc">#' + d.number + ' · ' + U.esc((d.user && d.user.login) || '') +
          (d.category && d.category.name ? ' · ' + U.esc(d.category.name) : '') + '</span>' +
          '<span class="row-meta"><span>' + U.timeAgo(d.updated_at || d.created_at) + '</span></span></span></button>';
      }).join('') + '</div>';
      UI.$$('[data-n]', host).forEach(function (b) {
        b.onclick = function () { window.Router.go('/' + full + '/discussions/' + b.getAttribute('data-n')); };
      });
    }).catch(function (e) {
      host.innerHTML = window.UI.errorBox(e) +
        '<button class="btn block mt8" id="dsweb">' + window.I18n.t('在浏览器打开讨论') + '</button>';
      var w = UI.$('#dsweb', host);
      if (w) w.onclick = function () { window.openWeb('https://github.com/' + full + '/discussions'); };
    });
  }

  function discussionDetail(repo, ctx, box) {
    var full = repo.full_name;
    var n = ctx.number;
    box.innerHTML = window.UI.skeleton(5);
    Promise.all([
      window.API.get('/repos/' + full + '/discussions/' + n, null, { cache: 30000 }),
      window.API.get('/repos/' + full + '/discussions/' + n + '/comments', { per_page: 100 }, { cache: 30000 })
        .catch(function () { return { data: [] }; })
    ]).then(function (rs) {
      var d = rs[0].data || {};
      var cs = rs[1].data || [];
      var mdctx = { repo: full, ref: repo.default_branch };
      box.innerHTML =
        '<div class="card" style="padding:12px">' +
        '<div class="rowflex" style="gap:8px;align-items:center">' +
        window.UI.avatar((d.user && d.user.login) || '', d.user && d.user.avatar_url, 24) +
        '<span class="grow"><b>' + U.esc((d.user && d.user.login) || '') + '</b>' +
        '<span class="muted tiny"> #' + d.number + ' · ' + U.timeAgo(d.created_at) + '</span></span>' +
        (d.answer_chosen_at ? '<span class="chip" style="color:var(--success)">' + window.I18n.t('已采纳答案') + '</span>' : '') +
        '</div>' +
        '<div style="font-weight:600;font-size:16px;margin:8px 0">' + U.esc(d.title || '') + '</div>' +
        (d.category && d.category.name ? '<div class="muted tiny" style="margin-bottom:6px">' + U.esc(d.category.name) + '</div>' : '') +
        '<div class="md">' + window.MD.render(d.body || '', mdctx) + '</div>' +
        '</div>' +
        (cs.length ? '<div class="card" style="padding:12px;margin-top:10px">' + cs.map(function (c) {
          return '<div style="padding:8px 0;border-bottom:1px solid var(--border-muted)">' +
            '<div class="rowflex" style="gap:8px;align-items:center">' +
            window.UI.avatar((c.user && c.user.login) || '', c.user && c.user.avatar_url, 20) +
            '<b class="tiny">' + U.esc((c.user && c.user.login) || '') + '</b>' +
            '<span class="muted tiny">' + U.timeAgo(c.created_at) + '</span></div>' +
            '<div class="md" style="margin-top:4px">' + window.MD.render(c.body || '', mdctx) + '</div></div>';
        }).join('') + '</div>' : '') +
        '<button class="btn block mt12" id="dsopen">' + window.I18n.t('在浏览器参与讨论') + '</button>';
      var open = UI.$('#dsopen', box);
      if (open) open.onclick = function () {
        window.openWeb('https://github.com/' + full + '/discussions/' + n);
      };
    }).catch(function (e) {
      box.innerHTML = window.UI.errorBox(e) +
        '<button class="btn block mt8" id="dsopen2">' + window.I18n.t('在浏览器打开') + '</button>';
      var b = UI.$('#dsopen2', box);
      if (b) b.onclick = function () { window.openWeb('https://github.com/' + full + '/discussions/' + n); };
    });
  }

  /* ============ 代码 ============ */
  function tabCode(repo, ctx, box) {
    var ref = ctx.ref || repo.default_branch;
    var path = ctx.path || '';
    state.ref = ref;

    if (ctx.kind === 'blob' && path) return showFile(repo, ref, path, box, ctx.query.view === 'src');

    box.innerHTML = '<div class="breadcrumb" id="bc"></div>' +
      /* 看的不是默认分支时给一条提示：目录长得不一样很容易被误判成「这仓库
         怎么少了一堆文件」，说一句「你正在看 X」能省掉这个误会，顺手给一个
         回默认分支的口子。放在面包屑**外面**——面包屑是单行横向滚动的，
         塞进去会被文件按钮挤到视野外，等于白给。 */
      (ref !== repo.default_branch ? '<div class="ref-note" id="refnote">' +
        window.icon('info', 12) + window.I18n.t('<span>正在看 <b class="mono">') + U.esc(ref) + window.I18n.t('</b>，不是默认分支</span>') +
        window.I18n.t('<span class="ref-note-go">回到 ') + U.esc(repo.default_branch) + '</span></div>' : '');
    var bc = UI.$('#bc', box);
    bc.innerHTML = '<button data-root="1">' + window.icon('repo', 14) + '</button>' +
      '<button data-root="1" style="margin-left:4px">' + U.esc(repo.name) + '</button>' +
      '<span style="margin-left:auto;display:flex;align-items:center;gap:6px">' +
      /* 上传是把本地文件搬进来，新建是直接在仓库里写一份 —— 官网的 Add file
         下拉里这两项是分开的，这里也给两个口子。 */
      /* 面交给 .bc-btn（--field）：原来这里写着内联 background: var(--bg)，
         深色下就是三块死黑的圆角块，收面的时候一个都没跟上。 */
      (canPush(repo) ? '<button id="nfbtn" class="bc-btn" title="' + window.I18n.t("新建文件") + '">' +
        window.icon('plus', 13) + '</button>' : '') +
      (window.Session.isLogin ? '<button id="upbtn" class="bc-btn" title="' + window.I18n.t("上传文件") + '">' +
        window.icon('upload', 13) + '</button>' : '') +
      refBtnHtml(ref, repo) +
      '</span>';
    // 面包屑：一层一层往回退，而不是不管在第几层都跳回仓库首页
    // 当前层自己不给点（点了是原地重载，看着像"卡住"）
    // 插入位置在右侧按钮组之前，顺序才对：仓库名 › 一级 › 二级
    var crumbs = path ? path.split('/') : [];
    var tail = bc.lastElementChild;
    crumbs.forEach(function (name, i) {
      var sub = crumbs.slice(0, i + 1);
      var btn = document.createElement('button');
      btn.className = 'crumb-seg';
      btn.innerHTML = window.icon('chevron-right', 12) + '<span>' + U.esc(name) + '</span>';
      btn.onclick = function () {
        if (i === crumbs.length - 1) return;
        window.Router.go(refUrl(repo, 'tree', sub.join('/'), ref));
      };
      bc.insertBefore(btn, tail);
    });
    // 回到仓库根目录；已经在根目录就不重复加载（否则看着像点了没反应）
    UI.$$('#bc > button[data-root="1"]', bc).forEach(function (b) {
      b.onclick = function () {
        if (!path) return;
        window.Router.go(refUrl(repo, 'tree', '', ref));
      };
    });
    UI.$('#refbtn', bc).onclick = function () { pickRef(repo, ref, path, 'tree'); };
    var backNote = UI.$('#refnote', box);
    if (backNote) backNote.onclick = function () {
      window.Router.go(refUrl(repo, 'tree', path, repo.default_branch));
    };
    var up = UI.$('#upbtn', bc);
    if (up) up.onclick = function () { uploadFile(repo, ref, path); };
    var nf = UI.$('#nfbtn', bc);
    if (nf) nf.onclick = function () { newFile(repo, ref, path); };

    return Promise.all([
      window.API.get('/repos/' + repo.full_name + '/contents/' + encodePath(path), { ref: ref }, { cache: 30000 }),
      path ? null : window.API.get('/repos/' + repo.full_name + '/readme', { ref: ref }, { cache: 60000 }).catch(function () { return null; }),
      path ? null : window.API.get('/repos/' + repo.full_name + '/languages', null, { cache: 300000 }).catch(function () { return null; })
    ]).then(function (rs) {
      var entries = rs[0].data || [];
      if (!Array.isArray(entries)) return showFile(repo, ref, path, box);
      entries.sort(function (a, b) {
        if (a.type === b.type) return a.name.localeCompare(b.name);
        return a.type === 'dir' ? -1 : 1;
      });
      var html = (path ? '' : syncForkBannerHtml(repo)) + '<div class="list" id="flist">' + entries.map(function (e, i) {
        var isDir = e.type === 'dir';
        var sub = isDir ? '' : '<span class="fmeta">' + U.bytes(e.size) + '</span>';
        // 在子目录里，接口返回的 path 是相对当前目录的（GitHub 就是这个约定），
        // 直接拼会把父级目录丢掉，点进去就跳到同级去了。这里补全成完整路径。
        var full = String(e.path || e.name || '');
        if (path && full.indexOf(path + '/') !== 0) full = path + '/' + full;
        // 目录名里的 # 和 ? 不转义会在 hash 路由里被当成片段/查询分隔符，
        // 结果就是点进去跳回仓库首页，所以路径必须走 encodePath
        var target = refUrl(repo, isDir ? 'tree' : 'blob', full, ref);
        /* 长按菜单要用到的东西一并挂在行上：
             data-i     —— 回查 entries 的下标
             data-fpath —— 完整路径（删文件时就是接口要的 path）
             data-ftype —— dir / file（删目录要递归，走的是另一条路）
             data-fsha  —— 文件的 blob sha，DELETE contents 必须带上，
                           相当于「我删的是这一版」的乐观锁 */
        return '<button class="file-row" data-go="' + U.esc(target) + '"' +
          ' data-i="' + i + '" data-fpath="' + U.esc(full) + '"' +
          ' data-ftype="' + (isDir ? 'dir' : 'file') + '"' +
          ' data-fsha="' + U.esc(e.sha || '') + '">' +
          '<span class="file-ico' + (isDir ? ' dir' : '') + '">' + window.icon(isDir ? 'file-directory-fill' : 'file', 16) + '</span>' +
          '<span class="fname">' + U.esc(e.name) + '</span>' + sub + '</button>';
      }).join('') + '</div>';

      // 根目录额外拼上「关于」卡片、语言分布和 README；
      // 子目录只用文件列表（原来整块都写在 if (!path) 里，
      // 导致点进任何文件夹都只剩一个空壳）
      if (!path) html = cloneCard(repo) + html;

      // README 在根目录默认展开；子目录里有 README 也在列表下面带上
      if (path && entries.some(function (e) { return /^readme(\.md|\.markdown)?$/i.test(e.name); })) {
        rs[1] = null;   // 子目录不重复请求 /readme，由下面按需加载
      }

      if (!path) {
        var langs = rs[2] && rs[2].data;
        if (langs && Object.keys(langs).length) {
          html += '<div class="card"><div class="list-row static" style="flex-direction:column;align-items:stretch">' +
            window.I18n.t('<div style="font-weight:600;margin-bottom:4px">语言</div>') + UI.langBar(langs) + '</div></div>';
        }
        var readme = rs[1] && rs[1].data;
        if (readme && readme.content) {
          /* 文件页对 .md 默认渲染（官网 Preview 同款）。这枚按钮写的是
             「查看源码」，就得真的落在源码上 —— 带着 view=src 进去。 */
          var rmUrl = refUrl(repo, 'blob', readme.path, ref);
          html += '<div class="card"><div class="list-row static" style="flex-direction:column;align-items:stretch">' +
            '<div class="rowflex" style="justify-content:space-between;margin-bottom:8px">' +
            '<span style="font-weight:600">' + U.esc(readme.name) + '</span>' +
            '<button class="btn sm" data-go="' + U.esc(rmUrl + (rmUrl.indexOf('?') >= 0 ? '&' : '?') + 'view=src') + '">' + window.I18n.t('查看源码') + '</button></div>' +
            '<div id="readme"></div></div></div>';
        }
      }

      box.insertAdjacentHTML('beforeend', html);
      bindSyncForkBanner(repo, box);
      window.bindRepoCards(box);
      /* 长按文件/文件夹弹出管理菜单（删除、重命名、下载…）。
         Release 列表早就有这套，文件列表却一直只绑了点击跳转 ——
         用户长按半天没反应，就是因为压根没挂。 */
      bindFileLongPress(repo, ref, entries, box);
      if (!path) {
        bindAbout(repo, box);
        var rm = UI.$('#readme', box);
        if (rm) {
          var rdata = rs[1].data;
          // 带上 ref 和 README 自己的路径：图片多为相对地址，
          // 渲染器要靠这俩才能补成 raw 地址（见 md.js 的 resolveImgUrl）
          window.MD.mount(rm, U.decodeBase64(rdata.content),
            { repo: repo.full_name, ref: ref, path: rdata.path });
          /* README 是文件列表画完之后才被塞进来的，翻译的第一轮根本看不见它。
           * 这里打一声招呼：翻译模块认出 .md 容器，会按整篇模式一次翻完，
           * 而不是等用户一屏一屏往下滚（实测一篇 1813 段的 README，
           * 滚动驱动要 25 秒才翻完，整篇模式 2.4 秒）。 */
          if (window.UI) UI.noticeRefresh(rm);
        }
      }
      window.bindHashLinks(box);
    }).catch(function (e) {
      box.insertAdjacentHTML('beforeend', e.status === 404 ? UI.empty('file', window.I18n.t("路径不存在"), U.esc(path) + window.I18n.t(' 在 ') + ref + window.I18n.t(" 上找不到"))
        : UI.errorBox(e));
    });
  }

  function encodePath(p) { return String(p || '').split('/').map(encodeURIComponent).join('/'); }

  /* ------------------------------------------------------------
   * 有限并发的 map
   *
   * 为什么需要它 ——
   *   上传文件夹原来是 `chain = chain.then(...)` 一路串下去：
   *   第 N 个文件必须等第 N-1 个彻底结束才出发。
   *   于是总耗时 = Σ(每个文件的传输时间 + 一次完整的网络往返)。
   *   传 30 个小文件、每个往返 600ms，光干等就是 18 秒 ——
   *   用户感受到的「特别慢」，绝大部分耗在这段纯等待上，不是带宽不够。
   *
   *   改成同时跑 CONCURRENCY 路之后，等待时间被摊平成
   *   「总传输量 / 带宽 + 一轮往返」，文件越多提速越明显。
   *
   * 为什么上限取 4 ——
   *   移动网络下 4 路通常就能把带宽吃满，再往上加只会让 TLS 握手、
   *   队头阻塞和丢包重传互相打架，整体反而更慢；
   *   而且 GitHub 对写操作有更严格的次级限流，并发太高容易撞上 403。
   *
   * 为什么失败不中断 ——
   *   一个文件上传失败不该拖垮整批。失败的收集起来最后一起报，
   *   成功的照常进提交（tree 里只挂成功的那些）。
   * ------------------------------------------------------------ */
  var UPLOAD_CONCURRENCY = 4;

  function mapLimit(items, limit, worker, onProgress) {
    var total = items.length;
    if (!total) return Promise.resolve({ done: [], failed: [] });
    var n = Math.max(1, Math.min(limit || 4, total));
    var idx = 0, finished = 0;
    var done = [], failed = [];

    function tick() {
      finished++;
      if (onProgress) {
        try { onProgress(finished, total); } catch (e) {
    }
      }
    }

    function runner() {
      if (idx >= total) return Promise.resolve();
      var i = idx++;
      var it = items[i];
      return Promise.resolve()
        .then(function () { return worker(it, i); })
        .then(function (v) { done.push({ item: it, value: v }); })
        .catch(function (e) { failed.push({ item: it, error: e }); })
        .then(tick)
        .then(runner);   // 这个跑完接着领下一个，池子始终是满的
    }

    var lanes = [];
    for (var i = 0; i < n; i++) lanes.push(runner());
    return Promise.all(lanes).then(function () { return { done: done, failed: failed }; });
  }

  /* ------------------------------------------------------------
   * 文件 / 文件夹的长按菜单
   *
   * 为什么以前长按没反应 ——
   *   .file-row 只绑了 data-go 的点击跳转，压根没挂长按监听。
   *   Release 列表有 bindRelLongPress，文件列表没有，两边不一致。
   *
   * 删除为什么比想象中麻烦 ——
   *   GitHub 的 contents 接口【只能删文件，不能删目录】。
   *   要删一个文件夹，得自己递归把里面所有文件逐个删掉 ——
   *   目录空了在 git 里自然就不存在了（git 不跟踪空目录）。
   *   所以「删文件夹」实际是一串删文件请求，耗时与文件数成正比。
   * ------------------------------------------------------------ */

  /** 把目录递归展开成一串待删文件路径（深度优先，子目录继续往下钻）
   *  @param stats 可选。传 {} 进来会额外记两个数：files（文件总数）、dirs（子目录总数），
   *               删除文件夹的提示要按「几个文件 + 几个子文件夹」说清楚，不能只说文件。
   */
  function listFilesDeep(repo, dirPath, ref, out, depth, stats) {
    out = out || [];
    depth = depth || 0;
    stats = stats || { files: 0, dirs: 0 };
    /* 兜底：目录套得太深多半是仓库结构异常，别把接口打爆 */
    if (depth > 12) return Promise.resolve(out);
    return window.API.get('/repos/' + repo.full_name + '/contents/' + encodePath(dirPath),
      { ref: ref }, { cache: 0 }).then(function (r) {
      var items = r.data || [];
      if (!Array.isArray(items)) items = [];
      /* 本层的文件直接收；子目录**并发**下钻。
         原来是挨个串行，目录一多光等往返就把时间耗光了。
         收集顺序不重要（只是凑一份待删清单），并发是安全的。 */
      var dirs = [];
      items.forEach(function (it) {
        if (it.type === 'dir') { dirs.push(it); return; }
        /* 文件之外，符号链接与子模块（gitlink）也是要删的条目 ——
           以前只收 type 'file'，含链接/子模块的目录走「按文件标删」时删不干净。
           普通文件的 mode 留空（contents 分不清 100644 / 100755），
           由调用方用 modeIndex 补；链接与子模块的 mode 这里就能定。 */
        if (it.type !== 'file' && it.type !== 'symlink' && it.type !== 'submodule') return;
        /* mode 就是 git 的 mode；kind 是 contents 的说法（file/symlink/submodule），
           只用来过滤「能不能当文件下载」—— tree API 的 type 只认 blob / tree / commit，
           把 kind 直接当 type 传上去会被 422 拒。 */
        out.push({ path: it.path, sha: it.sha,
                   mode: it.type === 'file' ? '' : modeOfContents(it), kind: it.type });
        stats.files++;
      });
      stats.dirs += dirs.length;
      return mapLimit(dirs, UPLOAD_CONCURRENCY, function (d) {
        return listFilesDeep(repo, d.path, ref, out, depth + 1, stats);
      });
    }).then(function () { return out; });
  }

  /** 删单个文件：DELETE /contents/{path}，必须带 sha + message + branch。
   *  sha 是服务端的并发校验值，给空串它只会回一句 Invalid request ——
   *  与其让用户对着那句英文发愣，不如在这里就说清「版本号没拿到」。 */
  function deleteFile(repo, fpath, sha, ref, msg) {
    if (!sha) return Promise.reject(new Error(window.I18n.t('没有拿到文件的版本号，请刷新后再删')));
    return window.API.del('/repos/' + repo.full_name + '/contents/' + encodePath(fpath), {
      message: msg,
      sha: sha,
      branch: ref
    });
  }

  /* ------------------------------------------------------------
   * 写操作互斥 + 过程状态
   *
   * 「点了没反应 → 再点一次」是最典型的误操作，代价还不小：
   *   · 删除文件夹：第一次正在递归清点（几十个请求），第二次又从头清一遍，
   *     两次都放行还会并发撞 409；
   *   · 重命名 / 移动：第二次拿的还是旧路径，必然 409 / 422。
   * 所以同一时刻只允许一个删除 / 改名在跑，全程压一层状态遮罩 ——
   * 既说清在干什么（文案随阶段改），也把底下的按钮一起挡住。
   * ------------------------------------------------------------ */
  var writeBusy = false;
  function runWriteOp(text, fn) {
    if (writeBusy) {
      UI.toast(window.I18n.t('正在处理，请稍候'));
      return Promise.resolve(null);
    }
    writeBusy = true;
    UI.busy(true, text);
    return Promise.resolve().then(fn).then(function (r) {
      writeBusy = false;
      UI.busy(false);
      return r;
    }, function (e) {
      writeBusy = false;
      UI.busy(false);
      throw e;
    });
  }

  /* ------------------------------------------------------------
   * 整目录一次提交删除（Git Data 接口）
   *
   * 为什么不能靠并发 DELETE ——
   *   contents 接口一次只删一个文件，而且每个 DELETE 都是「基于当前分支头新做一个提交」。
   *   同一分支上并发发出去，只有第一个能落，其余全部撞 409（"is at A but expected B"）。
   *   于是「删一个装了二三十个文件和几个子目录的文件夹」表现为：删掉几个、剩下的一堆失败、
   *   目录还挂着 —— 这就是「删除文件夹」看着只能处理单文件的根因。
   *
   * 换一条路：把「要删哪些路径」写进一个树，再提交一次、挪一次分支头。
   *   · 删除条目用 sha:null 表达（官方写法），base_tree 指向当前树
   *   · 不管几十条还是几百条，都只有一次提交，不存在并发冲突
   *   · 分支保护会拒绝挪 ref（403），抛错给上层，回退到逐个删除
   *
   * @returns Promise<{sha, count}>
   * ------------------------------------------------------------ */
  var TREE_BATCH = 200;   // 单次建树最多塞多少条，太大会被网关截

  /* 名字不能叫 refHeadSha —— 文件后半段（上传 / 改路径那条链）已经有一个同名的
     refHeadSha(full, branch)，后定义的会覆盖先定义的，传进来的是仓库对象就直接
     拼成 "[object Object]"、请求全部 404。这里单独取名，两条链互不相干。 */
  function branchTipSha(repo, ref) {
    return window.API.get('/repos/' + repo.full_name + '/git/ref/heads/' + encodePath(ref),
      null, { cache: 0 }).then(function (r) {
      var d = r && r.data;
      var list = Array.isArray(d) ? d : [d];
      for (var i = 0; i < list.length; i++) {
        var o = list[i] && list[i].object;
        if (o && o.sha) return o.sha;
      }
      throw new Error(window.I18n.t('找不到这个分支，确认名字对不对'));
    }).catch(function (e) {
      /* 标签 / 历史提交能看不能写，报「读不到分支」比报 404 有用 */
      if (e && e.status === 404) {
        throw new Error(window.I18n.t('当前不在分支上（标签或历史提交是只读的），请切到分支后再操作'));
      }
      throw e;
    });
  }

  /** 一次提交改一棵树：entries 语义同 GitHub tree API（sha:null 就是删掉这条）。
   *  @returns Promise<{sha, changed}>  changed=false 表示服务端算出来的树和原来一样，
   *           等于什么都没删 —— 上层据此换别的删法，绝不报「成功」糊弄。
   */
  function commitTreeChanges(repo, ref, entries, msg) {
    entries = (entries || []).filter(Boolean);
    if (!entries.length) return Promise.resolve({ sha: '', changed: false });
    return branchTipSha(repo, ref).then(function (headSha) {
      return window.API.get('/repos/' + repo.full_name + '/git/commits/' + headSha,
        null, { cache: 0 }).then(function (c) {
        var base = c.data && c.data.tree && c.data.tree.sha;
        if (!base) throw new Error(window.I18n.t('读不到这个分支的目录树'));
        /* 分批建树：每批拿上一批的结果当 base_tree，父提交始终是最初那个 ——
           全程只产生一个提交，中途不挪 ref，也就不留孤儿提交 */
        var chain = Promise.resolve({ tree: base, n: 0 });
        for (var i = 0; i < entries.length; i += TREE_BATCH) {
          (function (slice) {
            chain = chain.then(function (state) {
              return window.API.post('/repos/' + repo.full_name + '/git/trees',
                { base_tree: state.tree, tree: slice }).then(function (t) {
                return { tree: t.data && t.data.sha, n: state.n + slice.length };
              });
            });
          })(entries.slice(i, i + TREE_BATCH));
        }
        return chain.then(function (state) {
          return { tree: state.tree, base: base, parent: headSha, n: state.n };
        });
      }).then(function (st) {
        if (!st.tree || st.tree === st.base) return { sha: '', changed: false };
        return window.API.post('/repos/' + repo.full_name + '/git/commits',
          { message: msg, tree: st.tree, parents: [st.parent] }).then(function (c2) {
          var made = c2.data && c2.data.sha;
          if (!made) throw new Error(window.I18n.t('提交没有返回'));
          return window.API.patch('/repos/' + repo.full_name + '/git/refs/heads/' + encodePath(ref),
            { sha: made, force: false }).then(function () {
            return { sha: made, changed: true, count: st.n };
          });
        });
      });
    });
  }

  /** 删整目录·第一条路：把目录这一条 tree 条目从父树里摘掉。
   *  一条 entry 就够，跟里面有多少文件、多少层子目录都没关系。
   *  服务端要是算出来「没变化」或直接拒绝，抛错让上层换第二条路。 */
  function deleteDirInOneCommit(repo, ref, dirPath, msg) {
    if (!dirPath) return Promise.reject(new Error(window.I18n.t('目录没有被改动')));
    return commitTreeChanges(repo, ref,
      [{ path: dirPath, mode: '040000', type: 'tree', sha: null }], msg)
      .then(function (r) {
        if (!r.changed) throw new Error(window.I18n.t('目录没有被改动'));
        return r;
      });
  }

  /* ------------------------------------------------------------
   * 上传文件夹：自己逐层建树（自底向上），不把目录结构交给服务端猜
   *
   * 官方 Create a tree 文档写明：一次请求里只要同时出现「某个 tree」和
   * 「它下面的嵌套路径」，这个 tree 的内容就会被「新路径内容」整体覆盖。
   * 原实现全凭服务端按 `docs/a/b.txt` 隐式把 docs、docs/a 建出来，于是：
   *   · 仓库里已经有 docs/ 时，本批只带 docs/a.txt → docs 里原有文件被覆盖；
   *   · 文件多到分两批提交 → 第二批的 docs/x.txt 又盖掉第一批的 docs。
   * 两种都表现为「传了文件夹，子目录里的东西却没上去几个」。
   *
   * 现在按 git 本来的做法：每个目录都是一个完整的 tree（只含本层条目，
   * 子目录显式引用它自己的 sha），自底向上建，顶层挂到分支头上；
   * 每层先读一遍原来的内容，没被覆盖的条目原样留下 —— 只增不删。
   * ------------------------------------------------------------ */

  /** 把「一串完整路径」折成目录树：{files: [{name,mode,sha}], dirs: {名字: 节点}} */
  function groupEntriesByDir(entries) {
    var root = { files: [], dirs: Object.create(null) };
    (entries || []).forEach(function (en) {
      var segs = String((en && en.path) || '').split('/').filter(Boolean);
      if (!segs.length) return;
      var node = root;
      for (var i = 0; i < segs.length - 1; i++) {
        if (!node.dirs[segs[i]]) node.dirs[segs[i]] = { files: [], dirs: Object.create(null) };
        node = node.dirs[segs[i]];
      }
      node.files.push({ name: segs[segs.length - 1], mode: en.mode || '100644', sha: en.sha });
    });
    return root;
  }

  /** 两条 tree 条目是否完全一致（比 path / mode / type / sha，顺序无关） */
  function sameTree(a, b) {
    if ((a ? a.length : 0) !== (b ? b.length : 0)) return false;
    var m = Object.create(null);
    (a || []).forEach(function (x) { m[x.path] = x.mode + '|' + x.type + '|' + x.sha; });
    for (var i = 0; i < (b || []).length; i++) {
      var y = b[i];
      if (m[y.path] !== (y.mode + '|' + y.type + '|' + y.sha)) return false;
    }
    return true;
  }

  /** 自底向上建一层树，返回这一层的新 tree sha。
   *  @param baseTree 这一层原来的 tree sha（原来没有这个目录时给 null）
   */
  function buildUploadTree(repo, read, node, baseTree) {
    var baseList = baseTree ? read(baseTree) : Promise.resolve([]);
    return baseList.then(function (list) {
      var baseMap = Object.create(null);
      (list || []).forEach(function (x) { if (x && x.path) baseMap[x.path] = x; });
      var names = Object.keys(node.dirs);
      return mapLimit(names, 3, function (name) {
        var b = baseMap[name];
        /* 原来这层就有同名目录 → 拿它的 sha 当底继续合并；没有 → 从空开始 */
        return buildUploadTree(repo, read, node.dirs[name], (b && b.type === 'tree') ? b.sha : null)
          .then(function (sha) { return { name: name, sha: sha }; });
      }).then(function (r) {
        if (r.failed.length) {
          var pick = r.failed[0].error;
          throw new Error(window.I18n.t('创建子目录失败：') + (pick && pick.message ? pick.message : pick));
        }
        var dirSha = Object.create(null);
        r.done.forEach(function (x) { dirSha[x.value.name] = x.value.sha; });
        var fileMap = Object.create(null);
        node.files.forEach(function (f) { fileMap[f.name] = f; });

        var out = [];
        (list || []).forEach(function (x) {
          /* 被本批覆盖的同名项丢掉，其余（含没动过的子目录）原样保留 ——
             子目录直接引用原 sha，不必把它的内容读出来 */
          if (fileMap[x.path] || dirSha[x.path] !== undefined) return;
          out.push({ path: x.path, mode: x.mode, type: x.type, sha: x.sha });
        });
        node.files.forEach(function (f) {
          out.push({ path: f.name, mode: f.mode, type: 'blob', sha: f.sha });
        });
        Object.keys(dirSha).forEach(function (n) {
          out.push({ path: n, mode: '040000', type: 'tree', sha: dirSha[n] });
        });

        /* 这一层跟原来一模一样（重传的正是仓库里已有的内容）：复用原 sha，
           既省一个请求，也让「什么都没变」一路往上冒泡 */
        if (baseTree && sameTree(list, out)) return baseTree;
        return window.API.post('/repos/' + repo.full_name + '/git/trees', { tree: out }, { cache: 0 })
          .then(function (res) {
            var sha = res && res.data && res.data.sha;
            if (!sha) throw new Error(window.I18n.t('创建目录树失败'));
            return sha;
          });
      });
    });
  }

  /** 上传的落库：读分支头 → 逐层建树 → 一次提交 → 挪分支指针。
   *  整批只有一个提交，中途失败仓库里不会留半套文件。 */
  function commitUploads(repo, branch, msg, entries) {
    var read = treeReader(repo);   // 同一棵树只读一次
    var root = groupEntriesByDir(entries);
    return branchTipSha(repo, branch).then(function (head) {
      return window.API.get('/repos/' + repo.full_name + '/git/commits/' + head, null, { cache: 0 })
        .then(function (c) {
          var baseTree = c && c.data && c.data.tree && c.data.tree.sha;
          if (!baseTree) throw new Error(window.I18n.t('读不到这个分支的目录树'));
          return buildUploadTree(repo, read, root, baseTree).then(function (tree) {
            if (tree === baseTree) {
              var e = new Error(window.I18n.t('文件已在仓库里，内容完全一致，无需提交'));
              e.nochange = true;
              throw e;
            }
            return window.API.post('/repos/' + repo.full_name + '/git/commits',
              { message: msg, tree: tree, parents: [head] }).then(function (cm) {
              var made = cm && cm.data && cm.data.sha;
              if (!made) throw new Error(window.I18n.t('提交没有返回'));
              return window.API.patch('/repos/' + repo.full_name + '/git/refs/heads/' + encodePath(branch),
                { sha: made, force: false }).then(function () { return made; });
            });
          });
        });
    });
  }

  /** 删整目录·第二条路：把每个条目都标成 sha:null（官方文档里的写法）。
   *  目录里文件不多时请求体也就几 KB，几十上百条也只是一次提交。
   *
   *  条目允许是路径字符串（老调用）或 {path,mode,type}。删除本身只看 sha:null，
   *  mode 不参与匹配，但「这里写死 100644」被改名那条链抄走过一次、丢了可执行位 ——
   *  所以统一按条目自带的 mode / type 落，缺的用递归树索引补，补不到才退 100644。 */
  function deletePathsInOneCommit(repo, ref, items, msg) {
    var list = (items || []).filter(Boolean).map(function (it) {
      return (typeof it === 'string') ? { path: it } : it;
    });
    if (!list.length) return Promise.reject(new Error(window.I18n.t('目录没有被改动')));
    var needIdx = list.some(function (it) { return !it.mode; });
    var idxP = needIdx ? modeIndex(repo, ref) : Promise.resolve(null);
    return idxP.then(function (idx) {
      var entries = list.map(function (it) {
        var mode = it.mode || (idx && idx[it.path]) || '100644';
        /* tree API 的 type 只有 blob / tree / commit：160000 是子模块（commit），
           其余（含 120000 符号链接）都算 blob。 */
        return { path: it.path, mode: mode, type: (mode === '160000') ? 'commit' : 'blob', sha: null };
      });
      return commitTreeChanges(repo, ref, entries, msg);
    }).then(function (r) {
      if (!r.changed) throw new Error(window.I18n.t('目录没有被改动'));
      return r;
    });
  }

  /* ------------------------------------------------------------
   * 下载仓库里的单个文件（文件操作菜单里的「下载文件」）
   *
   * 老实现拼的是
   *   raw.githubusercontent.com/{owner}/{repo}/{ref}/{path}
   * 有两个致命伤，正是「这个功能点了没反应 / 下下来是坏的」的根因：
   *
   *   1) **私有仓库一律 404**。raw 这个域名不认 Authorization ——
   *      给它一个 Bearer 令牌也没用，GitHub 仍然按「匿名访问私有内容」处理。
   *      而用户手里的仓库多半是私有的，于是这个菜单项在自建库上等于废掉。
   *   2) **分支名带斜杠就拼坏**。旧代码用 encodeURIComponent('feat/x')，
   *      得到 feat%2Fx，而 raw 把 %2F 当字面量，路径根本对不上 → 404。
   *
   * 现在是把**两条官方路一起交给原生**（JsBridge.downloadRepoFile）：
   *   · api.github.com/repos/{r}/contents/{path}?ref={ref}
   *       + `Accept: application/vnd.github.raw` —— 公私库都能取，
   *         而且 App 自己显示同一个文件走的就是这条，能看就说明能下；
   *   · raw.githubusercontent.com/{r}/{ref}/{path} —— 公开库最快的一条，
   *         后面还接着用户配的各条加速镜像。
   * 原生按「contents → raw 直连 → raw 镜像」的顺序试，失败自动换下一条，
   * 下载列表里也有「更换通道」。令牌只发给 api.github.com，raw 与镜像不带。
   * ref 与 path 都按「路径段」编码，斜杠保留原样。
   * ------------------------------------------------------------ */
  function downloadRepoEntry(repo, ref, fpath, entry) {
    var name = (entry && entry.name) || fpathBase(fpath) || 'download';
    var rawUrl = 'https://raw.githubusercontent.com/' + repo.full_name + '/' +
      encodePath(ref) + '/' + encodePath(fpath);
    var apiUrl = 'https://api.github.com/repos/' + repo.full_name + '/contents/' +
      encodePath(fpath) + '?ref=' + encodeURIComponent(ref);
    /* 云速（jsdelivr）这条候选已经撤掉 —— 2026-12 实测 `cdn.jsdelivr.net/gh/…`
       现在对仓库文件一律 **301 → raw.githubusercontent.com**（连我们自己的
       公开仓库也是这样），等于绕回国内最容易断的那条路。留着它只会白占一个
       候选位、白等一个连接期，还在下载列表里显示成「云速」误导人。
       参数仍然传空串，原生侧那段代码保留，以兼容老前端。 */
    var cdnUrl = '';

    /* 令牌给 contents 接口用：私有库非它不可，公开库带着也不会出错（还能吃
       更高的限流额度）。原生侧走 raw / 镜像候选时会把凭据摘掉，所以这里
       不必再区分「公开就别带」。 */
    var headers = null;
    if (window.Native && typeof window.Native.authHeaders === 'function') {
      headers = window.Native.authHeaders();
      if (headers) headers.Accept = 'application/vnd.github.raw';
    }

    /* 不传 category：仓库文件就落在 Download/GitLite/ 根下，
       以前传的是 'file'，会在下载目录里平白多出一层 file/ 子文件夹。 */
    if (window.Native && typeof window.Native.downloadRepoFile === 'function' &&
        window.Native.downloadRepoFile(rawUrl, apiUrl, cdnUrl, name, headers)) {
      return;
    }
    /* 老桥（没有 downloadRepoFile）退到只给一条地址：私有库给 API，公开库给 raw */
    var sole = (repo.private && headers) ? apiUrl : rawUrl;
    if (window.Native && typeof window.Native.downloadFile === 'function' &&
        window.Native.downloadFile(sole, name, { headers: headers })) {
      return;
    }
    /* 没有原生下载能力时（网页里调试、或桥上缺方法）退回浏览器打开 raw 地址 */
    window.openWeb(rawUrl);
  }

  /* ------------------------------------------------------------
   * 下载整个文件夹（原生打包成 zip）
   * ------------------------------------------------------------
   * 为什么不在这里逐个文件调下载 ——
   *   落盘层是「单层目录 + 安全文件名」的模型（safeName 把 / 换成 _），
   *   逐个下会把结构压平：sub/a.txt 落成 sub_a.txt；几十个文件还会在下载
   *   管理页刷出一长串任务。原生打一个 zip：一条任务、一个文件、解压即得
   *   完整目录树。
   *
   * 为什么用 trees 接口清点 ——
   *   contents 要一层层问，目录深一点就是十几次往返；trees?recursive=1 一次
   *   拿全，还带每个文件的 size（正好拿来算总进度）。它有 truncated 标志
   *   （超大仓库会被截断），遇到就退回逐层收集 —— 宁可慢，也不漏文件。
   * ------------------------------------------------------------ */
  /* 与原生 DIRZIP_MAX_FILES 绑定：两边同时改，否则会「前端说要、原生只取一半」 */
  var MAX_ZIP_FILES = 300;

  function listDirFiles(repo, ref, dirPath) {
    var prefix = dirPath ? dirPath + '/' : '';
    return window.API.get('/repos/' + repo.full_name + '/git/trees/' + encodePath(ref),
      { recursive: 1 }, { cache: 0 }).then(function (r) {
      var d = r && r.data;
      if (!d || !Array.isArray(d.tree) || d.truncated) return null;
      var out = [];
      d.tree.forEach(function (t) {
        if (!t || t.type !== 'blob') return;
        if (prefix && String(t.path).indexOf(prefix) !== 0) return;
        out.push({ path: t.path, size: t.size > 0 ? t.size : 0 });
      });
      return out;
    }).catch(function () { return null; });
  }

  function downloadRepoDir(repo, ref, dirPath, folderName) {
    var T = window.I18n.t;
    var notSupported = function () {
      UI.toast(T('当前版本不支持打包下载，请更新到最新版'));
    };
    if (!window.Native || typeof window.Native.downloadDirZip !== 'function') {
      notSupported();
      return;
    }
    var name = folderName || fpathBase(dirPath) || 'folder';
    UI.busy(true, T('正在清点文件夹…'));
    /* 先 trees 一次拿全；截断或接口不通时退回逐层收集（没 size，进度按文件数走） */
    return listDirFiles(repo, ref, dirPath).then(function (list) {
      if (list !== null) return list;
      return listFilesDeep(repo, dirPath, ref, [], 0, { files: 0, dirs: 0 })
        .then(function (arr) {
          return (arr || []).filter(function (it) { return !it.kind || it.kind === 'file'; })
            .map(function (it) { return { path: it.path, size: 0 }; });
        });
    }).then(function (files) {
      UI.busy(false);
      if (!files || !files.length) {
        UI.toast(T('这个文件夹是空的'));
        return;
      }
      var cut = false;
      if (files.length > MAX_ZIP_FILES) { files = files.slice(0, MAX_ZIP_FILES); cut = true; }
      /* 令牌只给 contents 接口；raw 与镜像由原生摘掉凭据（和单文件下载同一套） */
      var headers = null;
      if (window.Native && typeof window.Native.authHeaders === 'function') {
        headers = window.Native.authHeaders();
        if (headers) headers.Accept = 'application/vnd.github.raw';
      }
      var base = dirPath ? dirPath + '/' : '';
      var out = files.map(function (f) {
        var rel = (base && f.path.indexOf(base) === 0) ? f.path.slice(base.length) : f.path;
        return {
          /* e 就是 zip 里的条目名：带一层同名文件夹，解压出来不会散成一地文件 */
          e: name + '/' + rel,
          api: 'https://api.github.com/repos/' + repo.full_name + '/contents/' +
            encodePath(f.path) + '?ref=' + encodeURIComponent(ref),
          raw: 'https://raw.githubusercontent.com/' + repo.full_name + '/' +
            encodePath(ref) + '/' + encodePath(f.path),
          size: f.size || 0
        };
      });
      if (!window.Native.downloadDirZip(JSON.stringify(out), name + '.zip', headers || null)) {
        notSupported();
        return;
      }
      if (cut) UI.toast(window.tf('文件太多，只打包前 {n} 个', { n: MAX_ZIP_FILES }));
    }).catch(function (e) {
      UI.busy(false);
      UI.toast(T('清点文件夹失败：') + (e && e.message ? e.message : e));
    });
  }

  /** 删除要用 sha 做并发校验。列表里的行带着它，文件内容页没有 ——
   *  内容页那条菜单以前传的是空串，DELETE 一律 422，表现就是
   *  「右上角 ⋯ 里点删除，弹一句看不懂的报错 / 什么也没发生」。
   *  这里在 sha 缺时现问一次 contents（只为了拿 sha，一个请求）。 */
  function ensureFileSha(repo, ref, fpath, sha) {
    if (sha) return Promise.resolve(sha);
    return window.API.get('/repos/' + repo.full_name + '/contents/' + encodePath(fpath),
      { ref: ref }, { cache: 0 }).then(function (r) {
      var d = r && r.data;
      var got = (d && !Array.isArray(d) && d.sha) || '';
      if (!got) throw new Error(window.I18n.t('没有拿到文件的版本号，请刷新后再删'));
      return got;
    });
  }

  function bindFileLongPress(repo, ref, entries, box) {
    if (!window.UI || typeof window.UI.bindLongPress !== 'function') return;
    var canWrite = window.Session.isLogin && canPush(repo);
    UI.$$('#flist .file-row', box).forEach(function (el) {
      var e = entries[Number(el.getAttribute('data-i'))];
      if (!e) return;
      var fpath = el.getAttribute('data-fpath') || e.path || e.name;
      var isDir = el.getAttribute('data-ftype') === 'dir';
      var fsha = el.getAttribute('data-fsha') || e.sha || '';

      var wasLong = UI.bindLongPress(el, function () {
        fileOpsMenu({
          repo: repo, ref: ref, path: fpath, name: e.name, isDir: isDir, sha: fsha,
          el: el, canWrite: canWrite, mode: 'list'
        });
      }, 550);
      /* 长按松手会带出一次合成 click —— 在这里吞掉，
         不然全局 data-go 委托会把「菜单背后的页面」跳走 */
      el.addEventListener('click', function (ev) {
        if (wasLong()) { ev.stopPropagation(); ev.preventDefault(); }
      });
    });
  }

  /**
   * 统一的「文件操作」菜单。
   *
   * 两个入口都指向这里：仓库页文件/文件夹的长按，和文件内容页右上角那枚 ⋯。
   * 条目按**目标类型**（文件 / 文件夹）和**所处上下文**自动增删 ——
   *   · 列表里：「打开」有意义；正在看内容时没有（已经在看了）。
   *   · 文件：复制内容、复制 Raw 链接、下载文件、分享、重命名、移动、删除。
   *   · 文件夹：没有内容和 Raw 链接可复制；整目录打包下载由原生做，
   *     所以有一条「下载文件夹（zip）」。
   *
   * @param o {repo, ref, path, name, isDir, sha, el, box, canWrite,
   *           mode:'list'|'view', getText(), onDeleted()}
   *          mode='view' 时 box 与 getText 用来做「编辑」和「复制内容」。
   */
  function fileOpsMenu(o) {
    var T = window.I18n.t;
    var repo = o.repo, ref = o.ref, path = o.path, isDir = !!o.isDir;
    var name = o.name || fpathBase(path);
    var entry = { name: name, path: path, sha: o.sha || '' };
    var rawUrl = 'https://raw.githubusercontent.com/' + repo.full_name + '/' +
      encodePath(ref) + '/' + encodePath(path);

    var items = [];
    if (o.mode !== 'view') {
      items.push({ icon: isDir ? 'file-directory-fill' : 'file', label: T('打开'), key: 'open' });
    }
    /*
      文件夹只剩「下载文件夹（zip）」这一条 —— 下载文件那几条
      （复制内容 / Raw 链接 / 下载文件 / 分享）只有文件才有。
      整目录打包由原生做：一条任务、一个 zip，解压即得完整目录树；
      这条路不进目录就无法实现（落盘层只认单层目录 + 扁平文件名）。
    */
    if (isDir) {
      items.push({ icon: 'download', label: T('下载文件夹（zip）'), key: 'dldir' });
    }
    if (!isDir) {
      if (o.canWrite && o.mode === 'view') {
        /* 就地改字要一个渲染容器，所以只有「正在看这个文件」时才有这条 */
        items.push({ icon: 'pencil', label: T('编辑'), key: 'edit' });
      }
      items.push({ icon: 'copy', label: T('复制内容'), key: 'copy' });
      items.push({ icon: 'link', label: T('复制 Raw 链接'), key: 'raw' });
      items.push({ icon: 'download', label: T('下载文件'), key: 'dl' });
      items.push({ icon: 'share-android', label: T('分享'), key: 'share' });
    }
    items.push('-');
    if (!o.canWrite) {
      items.push({ icon: 'shield', label: T('需要仓库写权限才能删除'), key: 'noperm', disabled: true });
    } else {
      items.push({ icon: 'pencil', label: isDir ? T('重命名此文件夹') : T('重命名此文件'), key: 'ren' });
      /* 移动（改路径）只给文件 —— 网页版也没有「移动文件夹」 */
      if (!isDir) items.push({ icon: 'file-directory-fill', label: T('移动（修改路径）'), key: 'move' });
      items.push('-');
      items.push({ icon: 'trash', label: isDir ? T('删除此文件夹') : T('删除此文件'), key: 'del' });
    }

    return UI.menu(name, items).then(function (k) {
      if (!k) return null;
      if (k === 'open') {
        return window.Router.go(refUrl(repo, isDir ? 'tree' : 'blob', path, ref));
      }
      if (k === 'edit') {
        /* 与双击内容同一条路：先进就地改字，改完「下一步」再进提交页。
           拿不到可编辑的代码行（图片、渲染态 Markdown 等）才退回整页编辑。 */
        if (startQuickEdit(repo, ref, path, o.box, null, o.getText)) return null;
        return startInlineEdit(repo, ref, path, o.box);
      }
      if (k === 'copy') {
        /* 正在看内容时手里就有原文，不再白跑一趟；从列表里唤起时才去取 */
        var txt = o.getText ? o.getText() : null;
        if (txt) return UI.copy(txt, T('已复制文件内容'));
        UI.loading(true);
        return window.API.text('/repos/' + repo.full_name + '/contents/' + encodePath(path),
          'application/vnd.github.raw', { params: { ref: ref }, cache: 0 })
          .then(function (t) {
            UI.loading(false);
            if (t === null || t === undefined) return UI.toast(T('这个文件太大，复制不了，请下载后查看'));
            UI.copy(t, T('已复制文件内容'));
          })
          .catch(function (e) {
            UI.loading(false);
            UI.toast(T('复制失败：') + (e && e.message ? e.message : e));
          });
      }
      if (k === 'raw') return UI.copy(rawUrl, T('Raw 链接已复制'));
      if (k === 'dl') return downloadRepoEntry(repo, ref, path, entry);
      if (k === 'dldir') return downloadRepoDir(repo, ref, path, name);
      if (k === 'share') {
        var shareUrl = repo.html_url + '/' + (isDir ? 'tree' : 'blob') + '/' +
          encodeURIComponent(ref) + '/' + path;
        return window.NativeBridge && NativeBridge.share
          ? NativeBridge.share(shareUrl, name)
          : UI.copy(shareUrl, T('链接已复制'));
      }
      if (k === 'ren') return openPathSheet(repo, ref, entry, path, isDir, 'ren', o.el);
      if (k === 'move') return openPathSheet(repo, ref, entry, path, isDir, 'move', o.el);
      if (k === 'del') {
        var p = isDir ? confirmDeleteDir(repo, ref, path, name, o.el)
                      : ensureFileSha(repo, ref, path, o.sha).then(function (sha) {
                          return confirmDeleteFile(repo, ref, path, sha, name, o.el);
                        }).catch(function (e) {
                          /* 补 sha 这一步就会失败（文件被删过、路径变了、网络）——
                             要当场说清，不能让它变成一条没人接的 rejection */
                          UI.toast(window.I18n.t('删除失败：') + (e && e.message ? e.message : e));
                          return false;
                        });
        /* 只有真删掉了才回调：以前失败（403 分支保护、409 被人先改过）也照样回调，
           文件内容页于是把用户甩回目录，还看不到失败原因 */
        return p && p.then ? p.then(function (ok) { if (ok && o.onDeleted) o.onDeleted(); }) : p;
      }
      return null;
    });
  }

  /* ------------------------------------------------------------
   * 重命名 / 移动（修改路径）
   *
   * 为什么不用 contents 接口 ——
   *   那个接口一次只写一个文件，「新建新路径 + 删除旧路径」天然是两次提交：
   *   中间那一刻仓库里新旧两份并存，别人这时候 pull 会拿到重复的东西；
   *   文件夹更惨，要一个文件一个文件搬，几十次请求、几十条提交。
   *
   * 走 Git Data 接口就没这问题：tree 里一次把「这些路径出现、那些路径消失」
   * 描述完，再挂到一条 commit 上，最后挪一下分支指针 —— 一次提交、原子生效，
   * 提交历史里也只有干干净净的一条，和网页版重命名的效果一致。
   * ------------------------------------------------------------ */

  function fpathDir(p) { var i = String(p).lastIndexOf('/'); return i < 0 ? '' : String(p).slice(0, i); }
  function fpathBase(p) { var s2 = String(p); return s2.slice(s2.lastIndexOf('/') + 1); }

  /** contents 响应的 type 只有 file / dir / symlink / submodule 四种 ——
   *  符号链接必须是 120000、子模块是 160000，其余按普通文件 100644。
   *  （contents 本身不给「100644 还是 100755」，那一位只能问树。） */
  function modeOfContents(d) {
    var t = (d && d.type) || '';
    if (t === 'symlink') return '120000';
    if (t === 'submodule') return '160000';
    return '100644';
  }

  /** {路径: mode} 索引：一次递归树请求，专门给「contents 回退」补 mode。
   *  截断/失败/超大仓库拿不到就返回空表，调用方退回由 contents 推断的那个值。 */
  function modeIndex(repo, ref) {
    return window.API.get('/repos/' + repo.full_name + '/git/trees/' + encodePath(ref),
      { recursive: 1 }, { cache: 0 }).then(function (r) {
      var t = (r && r.data) || {};
      var idx = Object.create(null);
      (t.tree || []).forEach(function (x) {
        if (x && x.type === 'blob' && x.path && x.mode) idx[x.path] = x.mode;
      });
      return idx;
    }).catch(function () { return Object.create(null); });
  }

  /** 老办法：把整棵树摊平，逐个 blob 造「新路径 + 旧路径置空」两条条目。
   *  只在「子树引用」那条捷径走不通时用（见 pathEntries）。 */
  function pathEntriesLegacy(repo, ref, treeSha, oldPath, newPath, isDir) {
    function fromTree() {
      return window.API.get('/repos/' + repo.full_name + '/git/trees/' + treeSha,
        { recursive: 1 }, { cache: 0 }).then(function (r) {
        var t = (r && r.data) || {};
        var all = t.tree || [];
        /* truncated：仓库大到 GitHub 截断了这份清单 —— 说明它不全，
           不能用它来判断「有没有东西要搬」，直接走下面的兜底路径 */
        if (t.truncated || !all.length) return null;
        var out = [];
        if (!isDir) {
          var hit = null;
          for (var i = 0; i < all.length; i++) {
            if (all[i].path === oldPath && (all[i].type === 'blob' || all[i].type === 'commit')) {
              hit = all[i]; break;
            }
          }
          if (!hit) return null;
          var hm = hit.mode || (hit.type === 'commit' ? '160000' : '100644');
          out.push({ path: newPath, mode: hm, type: hit.type, sha: hit.sha });
          out.push({ path: oldPath, mode: hm, type: hit.type, sha: null });
          return out;
        }
        var pre = oldPath + '/';
        all.forEach(function (x) {
          /* blob 之外还要认 commit —— 那是子模块（gitlink）。以前只收 blob，
             文件夹里挂着子模块的话，搬家会把它整个丢掉。 */
          if (x.type !== 'blob' && x.type !== 'commit') return;
          if (x.path.indexOf(pre) !== 0) return;
          var mode = x.mode || (x.type === 'commit' ? '160000' : '100644');
          out.push({ path: newPath + '/' + x.path.slice(pre.length), mode: mode,
                     type: x.type, sha: x.sha });
          out.push({ path: x.path, mode: mode, type: x.type, sha: null });
        });
        return out.length ? out : null;
      }).catch(function () { return null; });
    }

    /* contents 回退也要保住 mode —— 以前这里一律写 100644：
       · 改名一个可执行脚本 → 可执行位丢了（push 后拉下来就不「可执行」了）；
       · 改名一个符号链接 → 变成一份内容等于链接目标的普通文件；
       · 文件夹里有子模块 → 整个搬丢。
       contents 自己认得出 symlink / submodule（type 字段），但「100644 还是
       100755」它不给；所以再读一次**递归树**建 {路径: mode} 索引去补，
       读不到就按 contents 的 type 推断。 */
    function fromContents() {
      if (!isDir) {
        return Promise.all([
          window.API.get('/repos/' + repo.full_name + '/contents/' + encodePath(oldPath),
            { ref: ref }, { cache: 0 }),
          modeIndex(repo, ref)
        ]).then(function (rs) {
          var d = (rs[0] && rs[0].data) || {};
          if (!d.sha) throw new Error(window.I18n.t('读不到这个文件的内容'));
          var mode = rs[1][oldPath] || modeOfContents(d);
          var type = (mode === '160000') ? 'commit' : 'blob';
          return [{ path: newPath, mode: mode, type: type, sha: d.sha },
                  { path: oldPath, mode: mode, type: type, sha: null }];
        });
      }
      return Promise.all([listFilesDeep(repo, oldPath, ref), modeIndex(repo, ref)])
        .then(function (rs) {
        var files = rs[0] || [], idx = rs[1] || {};
        if (!files.length) throw new Error(window.I18n.t('这个文件夹是空的（git 不跟踪空目录），没有可移动的内容'));
        var out = [];
        files.forEach(function (f) {
          var rel = f.path.slice(oldPath.length);   // 以 / 开头
          var mode = f.mode || idx[f.path] || '100644';
          var type = (mode === '160000') ? 'commit' : 'blob';
          out.push({ path: newPath + rel, mode: mode, type: type, sha: f.sha });
          out.push({ path: f.path, mode: mode, type: type, sha: null });
        });
        return out;
      });
    }

    /* 单文件直接读 contents（一个小请求），不为改个名去下一整棵递归树 ——
       大仓库那棵树有好几 MB。文件夹没法用 contents 一次列全，才走 tree。 */
    if (!isDir) return fromContents();
    return fromTree().then(function (hit) { return hit || fromContents(); });
  }

  /** 这一次改名里读树的入口：同一棵树只请求一次（父树经常被读两遍）。 */
  function treeReader(repo) {
    var cache = {};
    return function (tree) {
      if (cache[tree]) return Promise.resolve(cache[tree]);
      return window.API.get('/repos/' + repo.full_name + '/git/trees/' + tree,
        null, { cache: 0 }).then(function (r) {
        var list = (r && r.data && r.data.tree) || [];
        cache[tree] = list;
        return list;
      });
    };
  }

  /** 沿路径逐层下钻，找出某一段在树里的条目（含 mode / type / sha）与它的父树。
   *  逐层取、不递归 —— recursive=1 在几十万文件的大仓库上会被服务端截断，
   *  而「截断」意味着看不见的文件不会被搬走，改完名字目录里就少东西。 */
  function digTreeEntry(read, baseTree, path) {
    var segs = String(path || '').split('/').filter(Boolean);
    if (!segs.length) return Promise.reject(new Error(window.I18n.t('没有找到要修改的文件')));
    var chain = Promise.resolve({ tree: baseTree, parent: '', last: null });
    segs.forEach(function (seg) {
      chain = chain.then(function (st) {
        return read(st.tree).then(function (list) {
          for (var i = 0; i < list.length; i++) {
            if (list[i].path === seg) return { tree: list[i].sha, parent: st.tree, last: list[i] };
          }
          throw new Error(window.I18n.t('没有找到要修改的文件'));
        });
      });
    });
    return chain;
  }

  /** 目标位置是不是已经有同名项：有就停下来，别把别人的文件覆盖掉 */
  function pathTaken(read, baseTree, parentDir, name) {
    var got = parentDir
      ? digTreeEntry(read, baseTree, parentDir).then(function (st) { return st.tree; })
      : Promise.resolve(baseTree);
    return got.then(read).then(function (list) {
      for (var i = 0; i < list.length; i++) if (list[i].path === name) return true;
      return false;
    }).catch(function () { return false; });   // 新路径的父目录还不存在 → 肯定没冲突
  }

  /** 把「旧路径 → 新路径」翻译成 tree 条目。
   *
   *  文件夹只给两条：新路径直接指向旧的子树 sha，旧路径置空。
   *  内容是同一批 tree / blob 对象，等于「整棵子树挂到新位置」——
   *  文件多少、套几层都一样是两条，mode（可执行位、symlink）也原样保留。
   */
  function pathEntriesViaTree(repo, baseTree, oldPath, newPath, isDir) {
    var read = treeReader(repo);
    return digTreeEntry(read, baseTree, oldPath).then(function (st) {
      var hit = st.last || {};
      if (isDir && hit.type !== 'tree') throw new Error(window.I18n.t('这不是文件夹'));
      /* type 必须照抄命中项：子模块是 type 'commit'（mode 160000），
         写成 'blob' 会被服务端拒掉，或者干脆变成一份空文件。 */
      var entries = hit.type === 'tree'
        ? [{ path: newPath, mode: '040000', type: 'tree', sha: hit.sha },
           { path: oldPath, mode: '040000', type: 'tree', sha: null }]
        : [{ path: newPath, mode: hit.mode || '100644', type: hit.type || 'blob', sha: hit.sha },
           { path: oldPath, mode: hit.mode || '100644', type: hit.type || 'blob', sha: null }];
      return pathTaken(read, baseTree, fpathDir(newPath), fpathBase(newPath)).then(function (taken) {
        if (taken) {
          var e = new Error(window.I18n.t('目标位置已经有同名项，换一个名字再试'));
          e.conflict = true;
          throw e;
        }
        return entries;
      });
    });
  }

  /** 统一入口：先走子树引用，走不通再退回摊平的老办法。
   *  「目标重名」是我们自己的判断，必须原样报给用户，不能让老办法去覆盖。 */
  function pathEntries(repo, ref, treeSha, oldPath, newPath, isDir) {
    return pathEntriesViaTree(repo, treeSha, oldPath, newPath, isDir)
      .catch(function (e) {
        if (e && e.conflict) throw e;
        return pathEntriesLegacy(repo, ref, treeSha, oldPath, newPath, isDir);
      });
  }

  /** 一个提交里完成路径变更：读分支头 → 造新 tree → 造 commit → 挪分支 */
  function applyPathChange(repo, ref, oldPath, newPath, isDir, message) {
    return window.API.get('/repos/' + repo.full_name + '/git/ref/heads/' + encodePath(ref), null, { cache: 0 })
      .catch(function (e) {
        /* 标签、历史提交都读得到内容但写不进去 —— 这是用户最常踩的坑，
           报「读不到分支」比报 404 有用得多 */
        if (e && e.status === 404) {
          throw new Error(window.I18n.t('当前不在分支上（标签或历史提交是只读的），请切到分支后再操作'));
        }
        throw e;
      })
      .then(function (r) {
        var headSha = r && r.data && r.data.object && r.data.object.sha;
        if (!headSha) throw new Error(window.I18n.t('读不到分支最新提交'));
        return window.API.get('/repos/' + repo.full_name + '/git/commits/' + headSha, null, { cache: 0 })
          .then(function (c) {
            var treeSha = c && c.data && c.data.tree && c.data.tree.sha;
            if (!treeSha) throw new Error(window.I18n.t('读不到最新提交的目录树'));
            return pathEntries(repo, ref, treeSha, oldPath, newPath, isDir)
              .then(function (entries) {
                if (!entries || !entries.length) throw new Error(window.I18n.t('没有找到要修改的文件'));
                return window.API.post('/repos/' + repo.full_name + '/git/trees',
                  { base_tree: treeSha, tree: entries }, { cache: 0 });
              })
              .then(function (tr) {
                var nt = tr && tr.data && tr.data.sha;
                if (!nt) throw new Error(window.I18n.t('创建目录树失败'));
                return window.API.post('/repos/' + repo.full_name + '/git/commits',
                  { message: message, tree: nt, parents: [headSha] }, { cache: 0 });
              })
              .then(function (cm) {
                var nc = cm && cm.data && cm.data.sha;
                if (!nc) throw new Error(window.I18n.t('创建提交失败'));
                /* force:false —— 分支在这期间被别人推过就让服务端拒掉，
                   宁可让用户重来一次，也不要静默覆盖别人的提交 */
                return window.API.patch('/repos/' + repo.full_name + '/git/refs/heads/' + encodePath(ref),
                  { sha: nc, force: false }, { cache: 0 });
              })
              .then(function () { return { head: headSha }; });
          });
      });
  }

  /** 重命名 / 移动的表单（两者只差一个输入框与提示） */
  function openPathSheet(repo, ref, entry, fpath, isDir, mode, el) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    var isMove = mode === 'move';
    var dir = fpathDir(fpath);
    var base = fpathBase(fpath);
    var title = isMove ? window.I18n.t('移动（修改路径）')
      : (isDir ? window.I18n.t('重命名文件夹') : window.I18n.t('重命名文件'));

    var body = (isMove
      ? UI.field({ label: window.I18n.t('新路径'), req: 1,
          control: UI.input({ id: 'mv-path', mono: 1, value: fpath, autocomplete: 'off' }),
          hint: window.I18n.t("相对仓库根目录的完整路径，如 docs/img/logo.png；中间不存在的目录会一并建出来。") })
      : '<div class="field"><label>' + window.I18n.t('新名称') + ' <span style="color:var(--danger)">*</span></label>' +
        UI.input({ id: 'mv-name', mono: 1, value: base, autocomplete: 'off' }) +
        '<div class="hint">' + (isDir
          ? window.I18n.t("只改名称，文件夹里的内容整体搬过去；不能含斜杠。")
          : window.I18n.t("只改名称，不改所在目录；改扩展名会让文件按另一种类型打开，请留意。")) + '</div></div>')
      + (isDir ? '<div class="hint" style="padding:0 12px 8px;color:var(--fg-muted)">' +
          window.I18n.t("整棵子树一次提交，文件再多、套几层都不会变慢。") + '</div>' : '')
      + '<div class="field"><label>' + window.I18n.t('提交说明') + '</label>' +
        UI.input({ id: 'mv-msg',
          value: (isMove ? window.I18n.t('移动 ') : window.I18n.t('重命名 ')) + base +
            (isMove ? window.I18n.t(' 到 ') + fpath : '') }) + '</div>';

    UI.sheet({
      title: title, icon: isMove ? 'file-directory-fill' : 'pencil', body: body,
      foot: UI.sheetFoot({ ok: window.I18n.t('保存') }),
      onMount: function () {
        var root = document.getElementById('sheet-root');
        var q = function (sel) { return root.querySelector(sel); };
        var nameEl = q('#mv-name'), pathEl = q('#mv-path'), msgEl = q('#mv-msg');

        /* 只改名字时把主文件名选中、留下扩展名 —— 多数重命名是为了改名，
           整段全选会让人一不小心把 .png 也删掉 */
        if (nameEl) {
          setTimeout(function () {
            try {
              nameEl.focus();
              var dot = isDir ? -1 : base.lastIndexOf('.');
              nameEl.setSelectionRange(0, dot > 0 ? dot : base.length);
            } catch (e) { }
          }, 60);
        }
        if (pathEl) {
          setTimeout(function () {
            try { pathEl.focus(); pathEl.setSelectionRange(pathEl.value.length, pathEl.value.length); } catch (e) { }
          }, 60);
        }

        q('[data-no]').onclick = function () { UI.closeSheet(); };

        q('[data-yes]').onclick = function () {
          var newPath;
          if (isMove) {
            newPath = String(pathEl.value || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
            if (!newPath) return UI.toast(window.I18n.t('请填写新路径'));
            if (newPath === fpath) return UI.toast(window.I18n.t('路径没有变化'));
            if (newPath.indexOf('//') >= 0 || /(^|\/)\.\.?(\/|$)/.test(newPath)) {
              return UI.toast(window.I18n.t('路径不合法'));
            }
          } else {
            var nn = String(nameEl.value || '').trim();
            if (!nn) return UI.toast(window.I18n.t('请填写新名称'));
            if (nn.indexOf('/') >= 0) return UI.toast(window.I18n.t('名称里不能有斜杠'));
            if (nn === '.' || nn === '..') return UI.toast(window.I18n.t('名称不合法'));
            if (nn === base) return UI.toast(window.I18n.t('名称没有变化'));
            newPath = (dir ? dir + '/' : '') + nn;
          }
          /* 目标已存在时 GitHub 会直接把它覆盖掉 —— 这个代价太大，先拦一道 */
          var lastBase = fpathBase(newPath);
          var cmt = String(msgEl.value || '').trim() ||
            (isMove ? (window.I18n.t('移动 ') + base + window.I18n.t(' 到 ') + newPath)
                    : (window.I18n.t('重命名 ') + base + window.I18n.t(' 为 ') + fpathBase(newPath)));
          /* 面板先收起：留着它，用户会在等待里再点一次「保存」——
             第二次拿的还是旧路径，必然 409 / 422，还把面板叠起来。
             收起来之后由状态遮罩接管，说明「正在改名」且挡住一切按钮。 */
          UI.closeSheet();
          runWriteOp(isMove ? window.I18n.t('正在移动…') : window.I18n.t('正在重命名…'), function () {
            return window.API.get('/repos/' + repo.full_name + '/contents/' + encodePath(newPath), { ref: ref }, { cache: 0 })
              .then(function (r) {
                if (r && r.data) throw new Error(window.I18n.t('目标位置已存在同名项：') + lastBase);
                return null;
              })
              .catch(function (e) {
                /* 404 才是「不存在，可以用」，其余错误（网络/权限）按失败处理，
                   不能因为读不到就当成空位往上写 */
                if (e && e.status === 404) return null;
                throw e;
              })
              .then(function () {
                return applyPathChange(repo, ref, fpath, newPath, isDir, cmt);
              })
              .then(function () {
                UI.busy(false);
                UI.toast((isMove ? window.I18n.t('已移动到 ') : window.I18n.t('已重命名为 ')) + fpathBase(newPath));
                /* 目录列表、文件页、README 全按路径缓存，改完必须清掉再重画 */
                try { window.API.clearCache('/repos/' + repo.full_name + '/contents'); } catch (e) { }
                try { window.API.clearCache('/repos/' + repo.full_name + '/git'); } catch (e) { }
                try { window.App.invalidate('/' + repo.full_name); } catch (e) { }
                window.Router.reload();
              }, function (e) {
                UI.busy(false);
                var m = e && e.message ? e.message : e;
                if (e && e.status === 403) m = window.I18n.t('没有写权限');
                else if (e && e.status === 422) m = window.I18n.t('名称或路径被拒绝（可能已存在或含非法字符）');
                else if (e && e.status === 409) m = window.I18n.t('分支刚被改动，请刷新后重试');
                UI.toast(window.I18n.t('操作失败：') + m);
              });
          });
        };
      }
    });
  }

  /** 删文件：问一句再删，删完把这一行从界面上抹掉 */
  function confirmDeleteFile(repo, ref, fpath, fsha, name, el) {
    return UI.confirm(window.I18n.t("删除文件"), window.I18n.t("确定删除 ") + name + window.I18n.t(" 吗？这个操作不可撤销。"), window.I18n.t('删除'), true)
      .then(function (ok) {
        if (!ok) return null;
        return runWriteOp(window.I18n.t('正在删除…'), function () {
          return deleteFile(repo, fpath, fsha, ref, window.I18n.t('删除 ') + name)
            .then(function () {
              UI.busy(false);
              UI.toast(window.I18n.t('已删除 ') + name);
              if (el && el.parentNode) el.parentNode.removeChild(el);
              return true;      // 调用方据此决定要不要「从这一页退出去」
            }, function (e) {
              UI.busy(false);
              UI.toast(window.I18n.t('删除失败：') + (e.status === 403 ? window.I18n.t("没有写权限") :
                e.status === 409 ? window.I18n.t("文件已被改动，请刷新后重试") : e.message));
              return false;
            });
        });
      });
  }

  /** 删文件夹：先递归清点（文件 + 子文件夹），确认后一次提交删掉整棵子树 */
  function confirmDeleteDir(repo, ref, dirPath, name, el) {
    var stats = { files: 0, dirs: 0 };
    /* 清点本身就是几十个请求 —— 也要挡住第二次点击，并说清在干什么 */
    return runWriteOp(window.I18n.t('正在清点文件夹内容…'), function () {
      return listFilesDeep(repo, dirPath, ref, [], 0, stats);
    }).then(function (files) {
      if (!files) return null;        // 被互斥拦下（另一次操作正在跑）
      if (!files.length) {
        return UI.toast(window.I18n.t("这个文件夹里没有可删的文件"));
      }
      /* 说清楚到底删多少：只报文件数，用户不知道那几个子文件夹算不算在内 */
      var tip = window.tf('将删除「{name}」下的 {n} 个文件、{d} 个子文件夹，不可撤销。',
        { name: name, n: files.length, d: stats.dirs }) +
        (files.length > 200 ? window.I18n.t("（数量较多，需要一点时间）") : '');
      return UI.confirm(window.I18n.t("删除文件夹"), tip,
        window.tf('删除 {n} 个文件', { n: files.length }), true).then(function (ok) {
        if (!ok) return null;
        var msg = window.I18n.t('删除 ') + name + window.I18n.t('（整个目录）');
        return runWriteOp(window.tf('正在删除 {n} 个文件…', { n: files.length }), function () {
          /* 先走最快那条（摘目录条目），不行再按文件标删，两条都被拒才退回逐个删 ——
             三层都失败通常是分支保护，那时逐个删同样会被挡，用户能看到具体报错。 */
          var oneShot = deleteDirInOneCommit(repo, ref, dirPath, msg).catch(function () {
            return deletePathsInOneCommit(repo, ref, files, msg);
          });
          return oneShot.then(function () {
            UI.busy(false);
            UI.toast(window.tf('已删除 {n} 个文件、{d} 个子文件夹', { n: files.length, d: stats.dirs }));
            if (el && el.parentNode) el.parentNode.removeChild(el);
          }, function () {
            /* 分支保护 / 网关拒绝这条捷径时不能就此作罢：
               退回逐个删除，与旧版行为一致，能删多少删多少。
               这一步可能删很久，状态文案要跟着换，别让人以为还在第一条路上 */
            UI.busy(true, window.I18n.t('一次提交被拒，改为逐个删除…'));
            return deleteEntriesOneByOne(repo, ref, files, name, el);
          });
        });
      });
    }).catch(function (e) {
      UI.busy(false);
      UI.toast(window.I18n.t("读取目录失败：") + e.message);
    });
  }

  /** 逐个删除（批量那条被拒时的退路）：并发跑，删完报「几个成功几个失败」 */
  function deleteEntriesOneByOne(repo, ref, files, name, el) {
    return mapLimit(files, UPLOAD_CONCURRENCY, function (f) {
      return deleteFile(repo, f.path, f.sha, ref,
        window.I18n.t('删除 ') + name + window.I18n.t("（清理目录）"));
    }).then(function (r) {
      UI.busy(false);     // 先收起遮罩，提示才看得见
      var done = r.done.length, failed = r.failed.length;
      UI.toast(failed ? window.tf('已删 {ok} 个，{bad} 个失败', { ok: done, bad: failed })
        : window.tf('已删除 {n} 个文件', { n: done }));
      if (!failed && el && el.parentNode) el.parentNode.removeChild(el);
    });
  }

  /**
   * 是否对仓库有写权限。
   * 官方 API 在 permissions 里给 push/admin；但部分接口（如搜索结果、缓存数据）
   * 不带 permissions，此时用「仓库归属人 == 当前登录用户」兜底，避免自己的仓库
   * 反而看不到新建/上传/发布入口。
   */
  function canPush(repo) {
    if (!window.Session.user) return false;
    if (repo.permissions && (repo.permissions.push || repo.permissions.admin)) return true;
    var owner = repo.owner || {};
    return !!owner.login && owner.login === window.Session.user.login;
  }

  /* ---------------- 克隆地址卡（原「关于」卡剩下的那部分） ----------------
   * 「关于」卡的正文（描述 / topics / 主页链接 / 许可证 / 分支 / 更新时间 /
   * star·fork·关注）已经整体上移进页首的摘要条 —— 那条本来就有描述和
   * star/fork/关注，信息留在两张卡里只会重复两遍、还占一整屏。
   * 卡片里跟正文无关的克隆地址块是件正经工具，单独留成一张卡。 */
  function cloneCard(repo) {
    return '<div class="card about-card"><div class="clone-box" style="margin-top:0;border-top:0;padding-top:0">' +
      '<div class="clone-head"><span class="t">' + window.I18n.t('克隆地址') + '</span>' +
      '<button class="btn sm" id="clone-copy">' + window.icon('copy', 13) + '<span id="clone-copy-t">' + window.I18n.t('复制') + '</span></button></div>' +
      '<div class="clone-seg" id="clone-seg">' +
      '<button data-k="https" class="active">HTTPS</button>' +
      '<button data-k="ssh">SSH</button>' +
      '<button data-k="zip">' + window.I18n.t('下载 ZIP') + '</button>' +
      '</div>' +
      '<div class="clone-row">' +
      UI.input({ id: 'clone-input', type: 'text', autocomplete: 'off', attrs: 'readonly spellcheck="false"' }) +
      '</div>' +
      window.I18n.t('<div class="clone-tip" id="clone-tip">点击输入框可全选地址，长按可复制。</div>') +
      '</div></div>';
  }

  function bindAbout(repo, box) {
    var input = UI.$('#clone-input', box);
    if (!input) return;
    var urls = {
      https: repo.clone_url || ('https://github.com/' + repo.full_name + '.git'),
      ssh: repo.ssh_url || ('git@github.com:' + repo.full_name + '.git'),
      zip: repo.html_url + '/archive/refs/heads/' + (repo.default_branch || 'main') + '.zip'
    };
    var kind = 'https';

    var paint = function () {
      input.value = urls[kind] || '';
      input.title = urls[kind] || '';
      var tip = UI.$('#clone-tip', box);
      if (tip) {
        tip.textContent = kind === 'zip' ? window.I18n.t("点击输入框可全选地址，或点右上角复制。") : window.I18n.t('点击输入框可全选地址，长按可复制。');
      }
      var cb = UI.$('#clone-copy-t', box);
      if (cb) cb.textContent = kind === 'zip' ? window.I18n.t('复制链接') : window.I18n.t("复制");
    };
    paint();

    UI.$$('#clone-seg button', box).forEach(function (b) {
      b.onclick = function () {
        kind = b.getAttribute('data-k');
        UI.$$('#clone-seg button', box).forEach(function (x) { x.classList.toggle('active', x === b); });
        paint();
      };
    });

    // 点击输入框 -> 自动全选，便于用户直接用键盘/输入法操作
    input.onclick = function () { input.focus(); input.select(); };
    input.onfocus = function () {
      // 粘性全选：避免每次点都反选
      if (input.selectionStart === input.selectionEnd) input.setSelectionRange(0, input.value.length);
    };

    var copyBtn = UI.$('#clone-copy', box);
    if (copyBtn) {
      copyBtn.onclick = function () {
        UI.copy(urls[kind], kind === 'zip' ? window.I18n.t('下载链接已复制') : window.I18n.t('克隆地址已复制'));
        var t = UI.$('#clone-copy-t', box);
        if (t) { var old = t.textContent; t.textContent = window.I18n.t('已复制'); setTimeout(function () { t.textContent = old; }, 1500); }
      };
    }
  }

  /**
   * 切换分支 / 标签 / 提交的选择器。
   *
   * 原来这里只是把 100 条分支和 100 条标签平铺出来，实际用起来有三个够不着：
   *   1. 分支多的仓库（几百条）找不到 —— 现在有搜索框；
   *   2. 超过 100 条就看不到后面的了 —— 现在能一页一页往下加载；
   *   3. 列表里没有的老标签、或者想直接看某次提交 —— 现在能手动填名字/SHA。
   *
   * 切换后**留在当前路径**：在 src/main.js 上切分支，切完还在 src/main.js
   * （新 ref 上没有这个文件时会退回目录视图，见 showFile 的兜底）。
   */
  function pickRef(repo, cur, path, kind) {
    var PAGE = 100;
    var st = { tab: 'branches', q: '', loaded: {}, done: {}, list: {}, err: {} };
    st.list.branches = []; st.list.tags = [];
    st.loaded.branches = 0; st.loaded.tags = 0;
    st.done.branches = false; st.done.tags = false;
    st.err.branches = false; st.err.tags = false;

    function load(which, cb) {
      if (st.done[which]) return cb && cb();
      var page = Math.floor(st.loaded[which] / PAGE) + 1;
      window.API.get('/repos/' + repo.full_name + '/' + which, { per_page: PAGE, page: page }, { cache: 60000 })
        .then(function (r) {
          var arr = r.data || [];
          st.list[which] = st.list[which].concat(arr);
          st.loaded[which] = st.list[which].length;
          if (arr.length < PAGE) st.done[which] = true;
          cb && cb();
        })
        .catch(function () {
          /* 拉失败和「真的没有」要分开说。原来两种情况都只显示一个空列表，
             标签本来就没有的仓库和标签拉挂了的仓库长得一模一样，
             用户只能猜是不是自己网络的问题。 */
          st.err[which] = true;
          st.done[which] = true;
          cb && cb();
        });
    }

    /** 分段标题上的数量。没加载出来时不标数字，免得「分支 ()」这种半截样子 */
    function segLabel(key, base) {
      if (!st.done[key] && !st.loaded[key]) return base;
      return base + ' (' + st.loaded[key] + ')';
    }

    /** 相对时间：标签列表里分得清哪个新哪个旧，比一串 SHA 有用 */
    function relTime(iso) {
      if (!iso) return '';
      return U.timeAgo(iso);
    }

    function rowsHtml() {
      var which = st.tab;
      var q = st.q.trim().toLowerCase();
      var all = st.list[which];
      var hit = q ? all.filter(function (x) { return String(x.name).toLowerCase().indexOf(q) >= 0; }) : all;
      var isTag = which === 'tags';
      var noun = isTag ? window.I18n.t('标签') : window.I18n.t('分支');
      if (!hit.length) {
        if (q) {
          return UI.empty(isTag ? 'tag' : 'git-branch', window.I18n.t("没有匹配「") + U.esc(st.q) + window.I18n.t("」的") + noun,
            window.I18n.t("换一个关键词，或点下面「手动输入」直接填名字"));
        }
        /* 三种「空」要分清：加载失败 / 这个仓库真没有 / 还在路上。
           原来一律显示「暂无标签」，拉挂了看着和真没有一样。 */
        if (st.err[which]) {
          return UI.empty(isTag ? 'tag' : 'git-branch', noun + window.I18n.t("没加载出来"),
            window.I18n.t("网络或接口出了点问题。点下面「手动输入」可以直接填名字，不用等列表。"));
        }
        if (st.done[which]) {
          return UI.empty(isTag ? 'tag' : 'git-branch', window.I18n.t("这个仓库还没有") + noun,
            isTag ? window.I18n.t("还没有打过任何版本标签。也点下面「手动输入」直接填提交号看某一版。")
                  : window.I18n.t("点下面「手动输入」可以直接填名字。"));
        }
        return window.I18n.t('<div class="ref-loading"><div class="spinner"></div><span>正在加载') + noun + '…</span></div>';
      }
      return '<div class="list">' + hit.map(function (x) {
        var name = x.name;
        var isDef = which === 'branches' && name === repo.default_branch;
        var when = relTime(x.commit && (x.commit.commit && x.commit.commit.author
          ? x.commit.commit.author.date : x.commit.date));
        return '<button class="list-row' + (name === cur ? ' sel' : '') + '" data-r="' + U.esc(name) + '">' +
          '<span style="color:var(--fg-muted)">' + window.icon(isTag ? 'tag' : 'git-branch', 16) + '</span>' +
          '<span class="row-main"><span class="row-title mono">' + U.esc(name) + '</span>' +
          (x.commit && x.commit.sha ? '<span class="row-desc mono">' + U.esc(x.commit.sha.substring(0, 7)) + '</span>' : '') + '</span>' +
          (when ? '<span class="row-desc">' + U.esc(when) + '</span>' : '') +
          (isDef ? window.I18n.t('<span class="chip">默认</span>') : '') +
          (x.protected ? '<span class="chip">' + window.icon('shield', 12) + '</span>' : '') +
          (name === cur ? '<span style="color:var(--accent)">' + window.icon('check', 16) + '</span>' : '') + '</button>';
      }).join('') + '</div>' +
        (!st.done[which] ? '<button class="btn block mt8" id="refmore">' + window.I18n.t('加载更多') + '</button>' : '');
    }

    UI.sheet({
      title: window.I18n.t("切换分支 / 标签"), full: true,
      body: '<div class="ref-pick">' +
        window.I18n.t('<div class="ref-hint">当前：<b class="mono">') + U.esc(cur || repo.default_branch) + '</b>' +
        (path ? window.I18n.t('　·　切完仍停在 <span class="mono">') + U.esc(path) + '</span>' : '') + '</div>' +
        '<div id="refsegwrap">' + UI.seg('refseg',
          [{ key: 'branches', label: segLabel('branches', window.I18n.t('分支')) },
           { key: 'tags', label: segLabel('tags', window.I18n.t('标签 / 版本')) }], 'branches') + '</div>' +
        '<div class="search-bar" style="position:static;border:0;padding:8px 0">' +
        UI.searchBox({ id: 'refq', type: 'search', placeholder: window.I18n.t("搜索分支名") }) + '</div>' +
        '<div id="reflist">' + window.I18n.t('<div class="ref-loading"><div class="spinner"></div><span>正在加载…</span></div>') + '</div>' +
        window.I18n.t('<button class="btn block mt8" id="refmanual">手动输入分支名 / 标签名 / 提交号</button>') +
        '</div>',
      onMount: function (body) {
        var listBox = UI.$('#reflist', body);
        var input = UI.$('#refq', body);
        var segWrap = UI.$('#refsegwrap', body);

        function paint() {
          listBox.innerHTML = rowsHtml();
          UI.$$('.list-row', listBox).forEach(function (b) {
            b.onclick = function () { goRef(b.getAttribute('data-r')); };
          });
          var more = UI.$('#refmore', listBox);
          if (more) more.onclick = function () {
            more.textContent = window.I18n.t('加载中…');
            load(st.tab, paint);
          };
          /* 分段上的数量要跟着加载进度更新，所以每次重画都要把标签换掉。
             重建整块并把点击重新挂上，比只改文字更省心（按钮就两个）。 */
          var cur0 = st.tab;
          segWrap.innerHTML = UI.seg('refseg',
            [{ key: 'branches', label: segLabel('branches', window.I18n.t('分支')) },
             { key: 'tags', label: segLabel('tags', window.I18n.t('标签 / 版本')) }], cur0);
          bindSeg();
        }

        function bindSeg() {
          UI.$$('#refseg button', segWrap).forEach(function (b) {
            b.onclick = function () {
              st.tab = b.getAttribute('data-v');
              st.q = input.value = '';
              input.placeholder = st.tab === 'tags' ? window.I18n.t("搜索标签 / 版本号") : window.I18n.t("搜索分支名");
              if (!st.loaded[st.tab] && !st.done[st.tab]) {
                listBox.innerHTML = window.I18n.t('<div class="ref-loading"><div class="spinner"></div><span>正在加载…</span></div>');
                load(st.tab, paint);
              } else paint();
            };
          });
        }

        function goRef(r) {
          if (!r || r === cur) return UI.closeSheet();
          UI.closeSheet();
          /* 目标是文件就还去文件（新 ref 上没有这个文件，showFile 会兜底
             退回目录），是目录就去目录 —— 总之不把人丢回仓库首页。 */
          window.Router.go(refUrl(repo, (kind === 'blob' ? 'blob' : 'tree'), path, r));
        }

        /* 输入即过滤（本地过滤已加载的）。不加防抖：这里最多几百条，
           每次按键重画一遍列表的开销肉眼看不见，加了反而有输入延迟感。 */
        /* 输入 / 回车 / 清除都交给 UI.onSearch —— 搜索框里那个 ✕ 以前没有，
           这一段 markup 手写时压根没做清除（其它四处都有，就这里缺）。 */
        UI.onSearch(body, 'refq', { input: function () { st.q = input.value; paint(); } });

        UI.$('#refmanual', body).onclick = function () {
          UI.prompt(window.I18n.t("查看指定的分支 / 标签 / 提交"), {
            desc: window.I18n.t("填分支名（如 feature/login）、标签名（如 v1.1.5）或某次提交的完整 SHA。") +
                  window.I18n.t("列表里没列全的老版本也能这么看。"),
            value: '', placeholder: window.I18n.t("main / v1.1.5 / 提交号")
          }).then(function (v) {
            v = (v || '').trim();
            if (v) goRef(v);
          });
        };

        bindSeg();
        load('branches', paint);
        /* 标签顺手预取：多数人切过去是要找某个老版本，点开就在，不用等一轮。
           预取回来如果数量变了，分段上的数字要跟着更新。 */
        load('tags', function () {
          if (st.tab === 'tags') paint();
          else UI.$$('#refseg button', segWrap).forEach(function (b) {
            if (b.getAttribute('data-v') === 'tags') {
              b.textContent = segLabel('tags', window.I18n.t('标签 / 版本'));
            }
          });
        });
      }
    });
  }

  /**
   * 生成一个 ref 下的链接。
   * ref 走 ?ref= 而不是塞在路径里 —— 见 app.js parseHash 里的说明。
   */
  function refUrl(repo, kind, path, ref) {
    var base = '/' + repo.full_name + '/' + kind + (path ? '/' + encodePath(path) : '');
    if (!ref) return base;
    return base + '?ref=' + encodeURIComponent(ref);
  }

  /** 面包屑/文件头里那枚「当前 ref」按钮：点开就能换分支、换标签、换版本 */
  function refBtnHtml(ref, repo) {
    var isDef = ref === repo.default_branch;
    return '<button id="refbtn" class="bc-btn' + (isDef ? '' : ' alt') + '">' +
      window.icon('git-branch', 13) + '<span>' + U.esc(ref || repo.default_branch) + '</span>' + window.icon('chevron-down', 12) + '</button>';
  }

  /* ---- 单文件查看 ---- */
  /* Markdown 文件的双态视图：官网的文件页对 .md 默认就是 Preview ——
   * README 里的语言切换、目录里的文档链接，点进来该看到的是排版好的正文，
   * 不是一屏行号。以前这里只有源码，于是点「简体中文」落到的是
   * README.zh-CN.md 的代码页，跟官网的行为对不上。
   * 源码仍一键可切；README 卡片上那枚「查看源码」带着 ?view=src 进来，
   * 落地就是源码态，语义不变。 */
  function mountMdViewer(text, box, repo, ref, path, name, startInSrc) {
    var body = UI.$('#fbody', box);
    /* 这一条是文件页唯一的横条：左边「渲染 / 源码」，右边留给换行开关
       （代码态）和「取消 / 提交更改」（就地编辑时），全在同一排 ——
       以前代码态会在它下面再顶一条 .code-tools，两条细横线叠着很浪费纵向空间。 */
    /* 「渲染 / 源码」是同一个视图的两面，不是两个操作 —— 做成一条分段控件
       （一道浅槽、选中那格浮起来），而不是两颗各带边框的胶囊。
       以前两颗 .btn.sm 一左一右地摆着，和右边「换行」那颗长得一模一样，
       一条横条上三颗同等重量的按钮，指示与开关分不出来。 */
    var bar = '<div class="file-bar" id="fbar">' +
      '<span class="fb-seg">' +
      '<button class="fb-seg-btn sel" data-mdv="render">' + window.I18n.t('渲染') + '</button>' +
      '<button class="fb-seg-btn" data-mdv="code">' + window.I18n.t('源码') + '</button>' +
      '</span></div>';
    function setBtn(active) {
      UI.$$('button[data-mdv]', body).forEach(function (b) {
        b.classList.toggle('sel', b.getAttribute('data-mdv') === active);
      });
    }
    function paintRender() {
      /* .md 自带的是排版，不带底 —— README 那边有 .card 兜着，文件页没有：
         正文原来直接摊在 #view 的画布上（--canvas 是一片实色 + 色晕，不跟
         「全局透明度」走）。结果是同一份 md，在 README 里能透、点进文件页
         就成了一块不动的底 —— 拖设置里那根滑块，页面上只有代码块和表格在变。
         这里补一层与 .card 同款的玻璃面：底色、模糊、发丝线全走
         --surface 那组令牌，材质和透明度从此跟其它页面一致。
         flat 是通栏版（不带左右留白和圆角）——「源码」那半边本来就是通栏的，
         渲染这半边要也做成内缩卡片的话，一按「源码 / 渲染」整块内容会横向跳 16px。 */
      body.innerHTML = bar + '<div class="card flat md-sheet"><div id="mdv"></div></div>';
      /* path 原样传给渲染器：相对图片要按这份文档自己的目录去补 raw 地址，
         和官网在 Preview 里显示这张图用的是同一条路。 */
      window.MD.mount(UI.$('#mdv', body), text, { repo: repo.full_name, ref: ref, path: path });
      setBtn('render');
      UI.$('button[data-mdv="code"]', body).onclick = paintSource;
    }
    function paintSource() {
      body.innerHTML = bar + '<div id="srcholder"></div>';
      /* 第五个参数 = 把工具按钮挂进这条现成的横条，而不是自己起一行 */
      paintCode(text, name, box, 'srcholder', '#fbar');
      setBtn('code');
      UI.$('button[data-mdv="render"]', body).onclick = paintRender;
    }
    /* 从「查看源码」进来的人，眼里要的是源码；但从 README 语言切换进来的人，
       眼里要的是中文正文 —— 切换条两种情况下都长在，谁都能一键切到另一边，
       官网就是这么排的。 */
    if (startInSrc) paintSource(); else paintRender();
  }

  function showFile(repo, ref, path, box, startInSrc) {
    var name = path.split('/').pop();
    /* 看文件的人才是最需要换分支的那一批 —— 原来这枚按钮只长在目录页的
       面包屑上，进了文件就再也切不了 ref，只能退两级回去切完再一路点回来。
       现在文件页也带一枚，切完仍停在这同一个文件上。 */
    /* 有写权限就给一枚「编辑」：看代码看出问题的时候，改一行的成本应该是
       就地改掉，而不是记下来回电脑前面开网页去改。 */
    var canEdit = window.Session.isLogin && canPush(repo);
    /* 右上角只留一枚「⋯」：编辑 / 复制 / 下载 / 分享 四枚按钮并排摆，
       在窄屏上会把文件路径挤到只剩「RE…」几个字符（截图里就是这样）。
       收进菜单后工具栏只剩「分支 + ⋯」，路径终于有地方显示完整。 */
    box.innerHTML = '<div class="code-meta"><div class="fbread mono" id="fbread"></div>' +
      '<span class="rowflex">' +
      refBtnHtml(ref, repo) +
      '<button class="btn sm" id="moref" aria-label="' + U.esc(window.I18n.t('更多操作')) + '" title="' + U.esc(window.I18n.t('更多操作')) + '">' + window.icon('kebab-horizontal', 14) + '</button>' +
      '</span></div><div id="fbody"><div style="padding:20px"><div class="spinner"></div></div></div>';

    /* 路径栏：目录段是**链接**，文件名是当前位置。
     *
     * 以前整条 path 塞进一个 <span class="mono"> 里，看了等于没看 ——
     * 想回上一层只能按返回键、或者退到目录页再一层层点进来；而且那一条
     * 是 nowrap + ellipsis，长路径从**尾部**截断，最先被砍掉的恰好是
     * 文件名（截图里「.github/workflows/only-to-git…」就是这么来的）。
     * 现在逐段渲染：目录段跟目录页面包屑一样是蓝色可点，点了直接跳到那一层；
     * 文件名留在末尾、完整显示，长路径横向可拖，默认滚到末尾先亮出文件名，
     * 两端按是否还有内容各自渐隐，避免「看着就是全路径了」的误判。 */
    (function buildFileCrumb() {
      var fb = UI.$('#fbread', box);
      if (!fb) return;
      var segs = String(path || '').split('/').filter(function (x) { return x !== ''; });
      segs.forEach(function (name, i) {
        var last = i === segs.length - 1;
        if (i) {
          var sep = document.createElement('span');
          sep.className = 'fb-sep';
          sep.textContent = '/';
          fb.appendChild(sep);
        }
        if (last) {
          var cur = document.createElement('span');
          cur.className = 'fb-cur';
          cur.textContent = name;
          fb.appendChild(cur);
        } else {
          var sub = segs.slice(0, i + 1).join('/');
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'fb-seg';
          b.textContent = name;
          b.title = sub;
          b.onclick = function () { window.Router.go(refUrl(repo, 'tree', sub, ref)); };
          fb.appendChild(b);
        }
      });
      function syncFade() {
        var max = fb.scrollWidth - fb.clientWidth;
        fb.classList.toggle('fade-l', max > 2 && fb.scrollLeft > 2);
        fb.classList.toggle('fade-r', max > 2 && fb.scrollLeft < max - 2);
      }
      function align() {
        var max = fb.scrollWidth - fb.clientWidth;
        /* 先滚到末尾：长路径下文件名比开头更有用 */
        if (max > 2) fb.scrollLeft = max;
        syncFade();
      }
      fb.addEventListener('scroll', syncFade);
      /* 这层壳可能还没进文档（宽度读出来是 0），所以延后一拍再对齐 */
      if (window.requestAnimationFrame) window.requestAnimationFrame(align);
      setTimeout(align, 60);
    })();

    UI.$('#refbtn', box).onclick = function () { pickRef(repo, ref, path, 'blob'); };
    /* 复制到剪贴板：优先用取回来的原文，而不是从 DOM 里读。
     *
     * 原因有两个，第二个是 PR #12 之后才有的：
     *   1. 渲染态下正文是渲染结果（图片、表格都成型了），页面上压根没有源码，
     *      老写法读 DOM 会复制到一份空字符串 —— 用取回来的原文兜住。
     *   2. 就算在源码态，代码现在是按行渲染的：每行是
     *      <span class="ln">行号</span><code class="lc">这一行</code>，
     *      直接 textContent 会把「1」「2」这些行号一起复制进去。
     *
     * 以前这里找的是 #srccode，而 paintCode 生成的 id 是 #codeview ——
     * 那个分支从来没被走到过（一直走 rawText 兜底），等于写错了 id 的死代码。 */
    var rawText = null;
    /* 右上角这枚 ⋯ 和列表里的长按菜单是**同一个** fileOpsMenu：
       条目、文案、动作都只有一份，改一处两边一起变。
       「复制内容」优先给取回来的原文，不用从 DOM 里读 —— 渲染态下页面上
       根本没有源码，源码态下读 textContent 又会把行号一起复制进去。 */
    var moreBtn = UI.$('#moref', box);
    if (moreBtn) moreBtn.onclick = function () {
      fileOpsMenu({
        repo: repo, ref: ref, path: path, name: name, isDir: false, sha: '',
        box: box, canWrite: canEdit, mode: 'view',
        getText: function () { return rawText; },
        /* 从这里删掉文件之后，这个文件的页面就没有意义了 —— 退回它所在的目录 */
        onDeleted: function () {
          window.Router.go(refUrl(repo, 'tree', path.split('/').slice(0, -1).join('/'), ref));
        }
      });
    };

    var isImage = /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/i.test(name);
    /* 双击代码区 = 就地改字：代码区原地变输入框，光标落在双击那一行，
       界面不跳、不换表单。挂在整个 #fbody 上做委托：paintCode / md 双态视图
       会重建里面的节点，挂在具体元素上会随旧节点一起没掉。
       按钮、链接、输入框里的双击不算（那是在操作控件，不是在改代码）。 */
    if (canEdit && !isImage) {
      var fbody = UI.$('#fbody', box);
      if (fbody) fbody.addEventListener('dblclick', function (e) {
        if (fbody.getAttribute('data-inline') === '1' ||
            fbody.getAttribute('data-quick') === '1') return;
        var t = e.target;
        if (t && t.closest && (t.closest('button') || t.closest('a') ||
            t.closest('input') || t.closest('textarea') || t.closest('select'))) return;
        /* Markdown 渲染态里的双击是在选正文里的字（代码块也一样），不该整个文件变编辑框 */
        if (t && t.closest && t.closest('#mdv')) return;
        startQuickEdit(repo, ref, path, box, e, function () { return rawText; });
      });
    }

    if (isImage) {
      var url = 'https://raw.githubusercontent.com/' + repo.full_name + '/' + encodeURIComponent(ref) + '/' + encodePath(path);
      UI.$('#fbody', box).innerHTML = '<div style="padding:14px;text-align:center"><img src="' + U.esc(url) + '" style="max-width:100%" onclick="window.UI.viewImage(this.src)"></div>';
      return;
    }

    /* .md 一律走双态容器；?view=src（README 卡片上的「查看源码」）决定落地在
       哪一边，其余入口（README 里的语言切换、目录里点 .md）默认渲染态 —— 官网同款。 */
    var isMd = /\.(?:md|markdown)$/i.test(name);

    /* 正文用 raw 媒体类型直接取纯文本。
     *
     * 以前走默认 JSON 形态：服务端把内容 base64 后塞进 content 字段 ——
     * 体积胖 33%，回来还得自己解码；而且这条形态有 **1MB 上限**，超过就
     * 只给 `encoding:"none"`、content 为空，于是稍微大一点的文件只能提示
     * 「文件过大，请使用下载」。官方文档写明：raw / object 媒体类型支持到
     * 100MB。换成 raw 之后，既省一趟编解码，也把可预览的文件大小上限
     * 从 1MB 抬到 100MB。
     */
    return window.API.text('/repos/' + repo.full_name + '/contents/' + encodePath(path),
      'application/vnd.github.raw', { params: { ref: ref }, cache: 60000 })
      .then(function (text) {
        if (text === null || text === undefined) throw new Error(window.I18n.t("文件过大，请使用下载"));
        rawText = text;
        if (isMd) { mountMdViewer(text, box, repo, ref, path, name, startInSrc); return; }
        paintCode(text, name, box);
      })
      .catch(function (e) {
        /* 刚切过分支 / 标签是最容易撞上 404 的时候：这个 ref 上压根没这个文件
           （新分支还没合、老版本里它还没被创建）。原来这里只会说「无法预览」，
           让人以为是文件坏了。先认出 404，明确告诉他是「这个分支上没有」，
           并给一个回到该 ref 目录的口子。 */
        var gone = e && (e.status === 404 || e.notFound);
        return fetchRaw(repo, ref, path).then(function (text) {
          if (text === null) throw e;
          rawText = text;
          if (isMd) { mountMdViewer(text, box, repo, ref, path, name, startInSrc); return; }
          paintCode(text, name, box);
        }).catch(function (e2) {
          var missing = gone || (e2 && (e2.status === 404 || e2.notFound));
          UI.$('#fbody', box).innerHTML = missing
            ? '<div style="padding:24px 16px;text-align:center">' +
              '<div style="color:var(--fg-muted);margin-bottom:12px">' +
              window.icon('file', 28) + '</div>' +
              '<div style="font-weight:600;margin-bottom:4px">' + window.tf('“{name}” 在 {ref} 上不存在', { name: name, ref: ref }) + '</div>' +
              '<div style="color:var(--fg-muted);font-size:13px;margin-bottom:14px">' +
              window.I18n.t("这个分支 / 版本里可能还没有这个文件，或者它已被删除。</div>") +
              window.I18n.t('<button class="btn primary" id="gotodir">看看 ') + U.esc(ref) + window.I18n.t(' 的目录</button>') +
              window.I18n.t('<button class="btn block mt8" id="goref">换个分支 / 版本</button></div>')
            : UI.empty('file', window.I18n.t("无法预览"), window.I18n.t("文件可能过大或为二进制格式，请点击下载"));
          var gd = UI.$('#gotodir', box);
          if (gd) gd.onclick = function () { window.Router.go(refUrl(repo, 'tree', path.split('/').slice(0, -1).join('/'), ref)); };
          var gr = UI.$('#goref', box);
          if (gr) gr.onclick = function () { pickRef(repo, ref, path, 'blob'); };
        });
      });
  }

  function fetchRaw(repo, ref, path) {
    var url = 'https://raw.githubusercontent.com/' + repo.full_name + '/' + encodeURIComponent(ref) + '/' + encodePath(path);
    if (window.Native.has()) {
      return window.Native.http('GET', url, null, { 'Accept': 'text/plain' }).then(function (res) {
        return res.status === 200 ? res.body : null;
      }).catch(function () { return null; });
    }
    return fetch(url).then(function (r) { return r.ok ? r.text() : null; }).catch(function () { return null; });
  }

  /* ============================================================
   * 代码展示 / 编辑的公共件：语言判定、高亮、按行切分、行号
   *
   * 为什么要「按行切分」：预览和编辑器都要「行号 + 自动换行」同时成立。
   * 若把整段高亮塞进一个 <pre> 再让它换行，一个逻辑行会占好几行，而旁边
   * 按逻辑行排的行号就对不上了。所以把高亮后的 HTML 拆成一行一个 <div>，
   * 每行左侧带自己的行号，换行时行号仍钉在该逻辑行首，不会错位。
   *
   * ⚠️ 不能对高亮后的 HTML 直接 split('\n') —— 一个 <span>（比如多行注释、
   * 多行字符串）会跨行，硬切会把标签撕断。这里按标签平衡来切：到行尾把
   * 未闭合的 <span> 补齐，行首再补回，保证每行都是独立合法的 HTML。
   * ============================================================ */
  /* 扩展名 → highlight.js 语言 id。只收包里真实存在的那些
     （vendor/highlight.min.js 的 listLanguages()：bash c cpp csharp css diff
     dockerfile go gradle graphql ini java javascript json kotlin markdown
     objectivec perl php plaintext python r ruby rust scala scss shell sql
     swift typescript xml yaml），查不到就按纯文本显示。

     ⚠️ 原来这里查不到会退回 hljs.highlightAuto() —— 那个函数要把内置的
     三十来套语法逐段试一遍打分。实测（同一台机器、同样文本）：500 行 1.5 秒、
     2000 行 4.9 秒、4000 行 17.6 秒，手机还要慢 3~5 倍。一个没有扩展名的
     LICENSE、Makefile 点开就是十几秒白屏。所以现在不猜了：认不出就当纯文本，
     颜色少一点，但打开即出内容。 */
  var CODE_LANG = {
    js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    ts: 'typescript', tsx: 'typescript',
    py: 'python', rb: 'ruby', pl: 'perl', pm: 'perl', php: 'php', r: 'r',
    scala: 'scala', sc: 'scala', swift: 'swift', go: 'go', rs: 'rust',
    c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
    cs: 'csharp', mm: 'objectivec', java: 'java', kt: 'kotlin', kts: 'kotlin',
    /* json5 / jsonc / jsonl 里带注释、单引号、无引号键，用 js 的语法上色
       才对得起来；纯 .json 仍按 JSON 上色 */
    json: 'json', jsonl: 'json', ndjson: 'json',
    jsonc: 'javascript', json5: 'javascript',
    html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml',
    vue: 'xml', plist: 'xml',
    css: 'css', scss: 'scss', sass: 'scss', less: 'css',
    md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml',
    sh: 'bash', bash: 'bash', zsh: 'bash', shell: 'shell', sql: 'sql',
    diff: 'diff', patch: 'diff', graphql: 'graphql', gql: 'graphql',
    ini: 'ini', toml: 'ini', conf: 'ini', cfg: 'ini', properties: 'ini', env: 'ini',
    gradle: 'gradle', dockerfile: 'dockerfile'
  };

  /* 没有扩展名、但一眼就知道是什么的文件名 */
  var NAME_LANG = { dockerfile: 'dockerfile', containerfile: 'dockerfile' };

  function langOf(name) {
    var base = String(name || '').split('/').pop().toLowerCase();
    if (NAME_LANG[base]) return NAME_LANG[base];
    var ext = base.split('.').pop().toLowerCase();
    return CODE_LANG[ext] || '';
  }

  function closeSpans(n) { var s = ''; for (var k = 0; k < n; k++) s += '</span>'; return s; }

  /** 把高亮后的 HTML 按换行拆成「每行一段独立合法 HTML」 */
  function splitHlLines(html) {
    var lines = [], open = [], buf = '', i = 0, len = html.length;
    while (i < len) {
      var c = html.charAt(i);
      if (c === '<') {
        var end = html.indexOf('>', i);
        if (end < 0) { buf += html.slice(i); break; }
        var tag = html.slice(i, end + 1);
        if (tag.charAt(1) === '/') { if (open.length) open.pop(); }
        else if (tag.charAt(tag.length - 2) !== '/') open.push(tag);
        buf += tag;
        i = end + 1;
      } else if (c === '\n') {
        lines.push(buf + closeSpans(open.length));
        buf = open.join('');
        i++;
      } else { buf += c; i++; }
    }
    lines.push(buf + closeSpans(open.length));
    return lines;
  }

  /** 高亮整段文本 → 每行 HTML 的数组 */
  function highlightLines(text, name) {
    var lang = langOf(name);
    var html;
    try {
      if (lang && window.hljs && hljs.getLanguage(lang)) {
        html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
      } else {
        /* 认不出语言就不猜，直接纯文本（见 CODE_LANG 上方的实测说明） */
        html = U.esc(text);
      }
    } catch (e) {
     html = U.esc(text); }
    /* 以 \n 结尾的文件 split 完会多出一个空行。GitHub 显示的行数 = 换行符个数，
       这里照样只留这么多 —— 否则每个文件末尾都凭空多一行，行号也跟着虚高 1。 */
    var rows = splitHlLines(html);
    if (rows.length > 1 && rows[rows.length - 1] === '') rows.pop();
    return rows;
  }

  /** 每行 HTML → 「行号 + 代码」的行 */
  /**
   * 行号栏的宽度：按总行数的位数算，最少 3 位。
   *
   * 原来写死 4em —— 一万行以上的文件（日志、锁文件、压缩前的 js）行号是 5 位，
   * 会被 4em 的框裁掉半个数字，看着像「行号少了一位」。
   */
  /* 单次渲染的行数上限。
     一个 1 MB 的 min.js 能有几万逻辑行，逐行建 <div> 会让首屏停在白屏几秒
     并吃掉几十 MB 内存 —— 手机上这是「打开就卡死」。超过就只画前这么多行，
     末尾明确写一句「仅显示前 N / M 行」，不假装文件就这么长。 */
  var MAX_CODE_ROWS = 4000;

  /**
   * @param {string[]} lines 已高亮的逐行 HTML
   * @param {boolean} [limit] true = 只画前 MAX_CODE_ROWS 行（**只用于只读预览**）。
   *        编辑器的高亮层必须和 textarea 逐行对齐，截断会让光标错位，所以那里不传。
   * @param {number} [totalAll] 真实总行数。传了就是「只读预览切了头」的情况 ——
   *        lines 里只有前 MAX_CODE_ROWS 行，末尾那句「仅显示前 N / M 行」要用它算 M。
   */
  function codeRowsHtml(lines, limit, totalAll) {
    var total = totalAll || lines.length;
    var shown = (limit && total > MAX_CODE_ROWS) ? Math.min(MAX_CODE_ROWS, lines.length) : lines.length;
    var h = '';
    for (var i = 0; i < shown; i++) {
      h += '<div class="crow" data-ln="' + (i + 1) + '"><span class="ln">' + (i + 1) + '</span>' +
        '<code class="lc hljs">' + lines[i] + '</code></div>';
    }
    if (shown < total) {
      h += '<div class="crow code-cut"><span class="ln">…</span>' +
        '<span class="lc">' + window.I18n.t('仅显示前') + ' ' + shown + ' / ' + total +
        ' ' + window.I18n.t('行') + '</span></div>';
    }
    return h;
  }

  /** 代码是否自动换行（预览与编辑器共用，记忆在设置里） */
  function isCodeWrap() {
    var v = window.Store.get('codeWrap');
    return v === undefined || v === null ? true : !!v;
  }
  function setCodeWrap(on) { window.Store.set('codeWrap', !!on); }


  /* ---------------- 「顺手查一下」徽标 ----------------
   *
   * 放在代码区顶部那条 .code-tools 里：左边是检查结果，右边是换行开关。
   * 没问题的文件只写一句灰字（免得让人以为这功能不存在）；有问题的那条
   * 是红的、可点，点了滚到那一行并闪一下 —— 几百行的文件里靠肉眼找漏括号
   * 是不现实的。
   */
  function lintChipHtml(li) {
    if (!li || !li.kind) return '';
    var label = (window.Lint && window.Lint.label) ? window.I18n.t(window.Lint.label(li.kind)) : '';
    if (li.ok) {
      return '<span class="code-lint ok">' + window.icon('check', 12) + ' ' +
        U.esc(label) + ' ' + window.I18n.t('语法正确') + '</span>';
    }
    /* 模板 + 占位：中文原句本身就是键，英文走 i18n-strings，占位值（括号、行号）
       是符号与数字，两种语言都不用翻 */
    var msg = li.msg || '';   /* lint 侧已经翻好，这里不再二次查表 */
    if (li.p) Object.keys(li.p).forEach(function (k) { msg = msg.split('{' + k + '}').join(li.p[k]); });
    return '<span class="code-lint bad" data-ln="' + li.line + '">' + window.icon('alert', 12) + ' ' +
      U.esc(label) + ' · ' + window.I18n.t('第') + li.line + window.I18n.t('行：') +
      U.esc(msg) + '</span>';
  }

  /** 滚到第 n 行并闪一下（找不到就算了，不抛） */
  function lintJump(host, n) {
    if (!host || !n) return;
    var row = host.querySelector('.code-lines .crow[data-ln="' + n + '"]');
    if (!row) return;
    try { row.scrollIntoView({ block: 'center' }); } catch (e) { row.scrollIntoView(); }
    row.classList.add('lint-hit');
    setTimeout(function () { row.classList.remove('lint-hit'); }, 1800);
  }

  function paintCode(text, name, box, holderId, barSel) {
    /* 先按行数掐头再高亮。只读预览本来就只画 MAX_CODE_ROWS 行，但高亮是对
       **全文**做的 —— 一个 5 MB 的 min.js 有几万逻辑行，先全文高亮一遍再把
       99% 丢掉，首屏就停在那儿转圈（2000 行 1.2 秒、4000 行 1.5 秒，手机乘
       3~5；五万行量级直接是灾难）。切头之后高亮量恒定在 4000 行，真实总行数
       交给 codeRowsHtml 拼那句「仅显示前 N / M 行」。 */
    var all = text.split('\n');
    if (all.length > 1 && all[all.length - 1] === '') all.pop();
    var totalLines = all.length;
    var shownText = totalLines > MAX_CODE_ROWS ? all.slice(0, MAX_CODE_ROWS).join('\n') : text;
    var lines = highlightLines(shownText, name);
    var wrap = isCodeWrap();
    var size = window.Store.get('codeFont') || 13;
    /* holderId：Markdown 双态视图里的「源码」态 —— 切换条已经占着 #fbody
       的顶部，代码只能写进它下面的容器里。不传就还是原来的整块 #fbody。 */
    /* 结构检查：整段文本、不看截断（截断只影响画多少行，不该放过末尾的错误） */
    var lint = null;
    try { if (window.Lint) lint = window.Lint.check(text, name); } catch (e) { lint = null; }
    var chip = lintChipHtml(lint);
    var host = holderId ? UI.$('#' + holderId, box) : UI.$('#fbody', box);
    if (!host) host = UI.$('#fbody', box);
    if (!host) return;
    /* barSel：文件页顶部已经有一条横条时（Markdown 的「渲染 / 源码」），
       工具按钮就挂进去，不再自己再起一行 —— 一屏顶上摞两条横线，
       每条都只有一枚小按钮，白白吃掉两三行代码的高度。 */
    var bar = barSel ? UI.$(barSel, box) : null;
    /* card flat：源码这块面也走全应用的玻璃材质（底色 --surface、模糊、上下发丝线），
       见 css 里 .code-view 的说明 —— 原来是 .code-lines 自己刷一层
       --code-surface，比卡片亮一档、又没有折射，于是「渲染」和「源码」
       一按就换了个色号，整页里就它一块面跟别处不一样。 */
    var toolsHtml = chip + '<button class="fb-tgl" id="wraptgl"></button>';
    /* 没有现成横条（非 Markdown 的文件：json / yml / java …）时，自己也起一条
       .file-bar，和 md 那页长得一模一样 —— 以前这里是嵌在 .card 里面的
       .code-tools：卡片已经有 --surface 了，条上又刷一层同样的 --surface，
       于是这一条比上下都亮一档，深浅主题下都是「与全局不一致」的那块。
       现在条在卡片外面、直接贴画布，材质与 .file-bar 同源，
       json 和 md 两页的顶条终于是同一块颜色。 */
    host.innerHTML =
      (bar ? '' : '<div class="file-bar"><span class="code-tools in-bar">' + toolsHtml + '</span></div>') +
      '<div class="card flat code-view' + (wrap ? ' wrap' : '') + '" id="codeview">' +
        '<div class="code-lines" style="font-size:var(--code-font, ' + size + 'px);' + U.lnCols(totalLines) + '">' + codeRowsHtml(lines, true, totalLines) + '</div>' +
      '</div>';
    if (bar) {
      var tools = document.createElement('span');
      tools.className = 'code-tools in-bar';
      tools.innerHTML = toolsHtml;
      bar.appendChild(tools);
    }
    var tgl = UI.$('#wraptgl', bar || host);
    if (tgl) {
      var paintTgl = function () {
        var on = isCodeWrap();
        tgl.innerHTML = window.icon('three-bars', 13) + ' ' + (on ? window.I18n.t('不换行') : window.I18n.t('自动换行'));
      };
      paintTgl();
      tgl.onclick = function () {
        var next = !isCodeWrap();
        setCodeWrap(next);
        var cv = UI.$('#codeview', host);
        if (cv) cv.classList.toggle('wrap', next);
        paintTgl();
      };
    }
    if (lint && !lint.ok) {
      var hitChip = (bar || host).querySelector('.code-lint.bad');
      if (hitChip) hitChip.onclick = function () { lintJump(host, lint.line); };
    }
    if (window.UI) UI.noticeRefresh(host);
  }

  /* ============ 议题 / PR 列表 ============ */

  /* 议题/PR 列表每页条数。GitHub 单页最多 100，取 30 与网页端默认一致，
     翻页时加载更多追加到列表末尾。 */
  var ISSUE_PAGE_SIZE = 30;
  /* 自动续拉空页的上限：议题列表里 PR 会被过滤掉，整页都是 PR 的情况
     理论上能连续出现好几次。给个上限，接口异常时不至于无限请求。 */
  var MAX_EMPTY_PAGES = 10;
  /* 自动加载的预取距离：哨兵进入视口下方这么多像素就开始拉下一页。
     给足提前量，用户「快划到底」时新内容已经在了，感知上是无缝的。 */
  var PRELOAD_PX = 320;
  /* 首屏自动补页的上限（见 maybeFill） */
  var AUTO_FILL_MAX = 5;

  function issueParams(ctx, isPR, page) {
    /* 默认排序与 GitHub 网页端一致：按创建时间倒序（最新创建在前）。
       原来写死 sort=updated，导致 App 里的议题顺序和网页端对不上，
       用户以为「漏了几条」。现在默认 created，用户仍可在筛选里手动切回 updated。 */
    var sort = ctx.query.sort || 'created';
    var p = { state: ctx.query.state || 'open', per_page: ISSUE_PAGE_SIZE, sort: sort, direction: 'desc' };
    if (page) p.page = page;
    if (ctx.query.labels) p.labels = ctx.query.labels;
    if (ctx.query.assignee) p.assignee = ctx.query.assignee;
    if (ctx.query.creator) p.creator = ctx.query.creator;
    if (ctx.query.milestone) p.milestone = ctx.query.milestone;
    return p;
  }

  function listFilterBar(repo, ctx, isPR, box, onReload) {
    var base = '/' + repo.full_name + (isPR ? '/pulls' : '/issues');
    var html = '<div style="padding:10px 12px 4px">' +
      UI.seg('ist', [{ key: 'open', label: window.I18n.t('待处理') }, { key: 'closed', label: window.I18n.t('已完成') }, { key: 'all', label: window.I18n.t('全部') }], ctx.query.state || 'open') +
      '</div><div class="chips">' +
      '<span class="chip" id="f-label">' + window.icon('tag', 13) + window.I18n.t('标签') + '</span>' +
      '<span class="chip' + (ctx.query.milestone ? ' active' : '') + '" id="f-ms">' + window.icon('milestone', 13) +
      (ctx.query.milestone ? U.esc(ctx.query.milestone) : window.I18n.t('里程碑')) + '</span>' +
      '<span class="chip" id="f-assign">' + window.icon('person', 13) + window.I18n.t('指派') + '</span>' +
      '<span class="chip" id="f-sort">' + window.icon('filter', 13) + window.I18n.t('排序') + '</span>' +
      '<span class="chip" id="f-search">' + window.icon('search', 13) + window.I18n.t('搜索') + '</span>' +
      '<span class="chip" id="f-more">' + window.icon('filter', 13) + window.I18n.t('更多筛选') + '</span>' +
      (ctx.query.labels || ctx.query.assignee || ctx.query.milestone ? '<span class="chip" id="f-clear">' + window.icon('x', 13) + window.I18n.t('清除筛选') + '</span>' : '') +
      '</div>';
    return html;
  }

  function bindFilters(repo, ctx, isPR, box, reload) {
    var base = '/' + repo.full_name + (isPR ? '/pulls' : '/issues');
    UI.$$('#ist button', box).forEach(function (b) {
      b.onclick = function () {
        var q = Object.assign({}, ctx.query, { state: b.getAttribute('data-v') });
        window.Router.go(base + '?' + qs(q));
      };
    });
    var fl = UI.$('#f-label', box);
    if (fl) fl.onclick = function () {
      window.API.get('/repos/' + repo.full_name + '/labels', { per_page: 100 }, { cache: 60000 }).then(function (r) {
        var items = (r.data || []).map(function (l) { return { icon: 'tag', label: l.name, key: l.name }; });
        if (!items.length) return UI.toast(window.I18n.t('该仓库没有标签'));
        UI.menu(window.I18n.t("按标签筛选"), items, {}).then(function (k) {
          if (k) window.Router.go(base + '?' + qs(Object.assign({}, ctx.query, { labels: k })));
        });
      });
    };
    var fa = UI.$('#f-assign', box);
    if (fa) fa.onclick = function () {
      window.API.get('/repos/' + repo.full_name + '/assignees', { per_page: 100 }, { cache: 60000 }).then(function (r) {
        var users = r.data || [];
        var items = users.map(function (u) { return { icon: 'person', label: u.login, key: u.login }; });
        if (window.Session.user) items.unshift({ icon: 'person', label: window.I18n.t("指派给我（@") + window.Session.user.login + '）', key: window.Session.user.login });
        items.push({ icon: 'circle-slash', label: window.I18n.t("未指派"), key: 'none' });
        UI.menu(window.I18n.t("按指派人筛选"), items, {}).then(function (k) {
          if (k) window.Router.go(base + '?' + qs(Object.assign({}, ctx.query, { assignee: k })));
        });
      });
    };
    /* 里程碑筛选：顺手给一个「管理」入口 —— 想改的人多半是从这里发现
       还缺一个里程碑，而不是先想到去「更多」里找。 */
    var fm = UI.$('#f-ms', box);
    if (fm) fm.onclick = function () {
      window.API.get('/repos/' + repo.full_name + '/milestones',
        { state: 'all', per_page: 100, sort: 'due_date', direction: 'asc' }, { cache: 30000 }).then(function (r) {
        var ms = r.data || [];
        var items = ms.map(function (m) {
          return { icon: m.state === 'open' ? 'milestone' : 'issue-closed', label: m.title, key: String(m.number) };
        });
        if (ctx.query.milestone) items.unshift({ icon: 'x', label: window.I18n.t("不按里程碑筛选"), key: '__none' });
        items.push('-');
        items.push({ icon: 'gear', label: window.I18n.t("管理里程碑…"), key: '__manage' });
        if (!items.length) UI.toast(window.I18n.t("该仓库还没有里程碑"));
        UI.menu(window.I18n.t("按里程碑筛选"), items).then(function (k) {
          if (!k) return;
          if (k === '__manage') return window.Router.go('/' + repo.full_name + '/milestones');
          if (k === '__none') {
            var q = Object.assign({}, ctx.query); delete q.milestone;
            return window.Router.go(base + '?' + qs(q));
          }
          window.Router.go(base + '?' + qs(Object.assign({}, ctx.query, { milestone: k })));
        });
      }).catch(function () { UI.toast(window.I18n.t("读取里程碑失败")); });
    };
    var fs = UI.$('#f-sort', box);
    if (fs) fs.onclick = function () {
      UI.menu(window.I18n.t('排序方式'), [
        { icon: 'clock', label: window.I18n.t('最近更新'), key: 'updated' },
        { icon: 'plus', label: window.I18n.t('最新创建'), key: 'created' },
        { icon: 'comment', label: window.I18n.t('评论最多'), key: 'comments' }
      ]).then(function (k) {
        if (k) window.Router.go(base + '?' + qs(Object.assign({}, ctx.query, { sort: k })));
      });
    };
    /* 全文搜索 / 高级筛选：官方 Issues 的搜索语法走 /search/issues */
    var fq = UI.$('#f-search', box);
    if (fq) fq.onclick = function () { openIssueSearch(repo, ctx, ''); };
    var fm2 = UI.$('#f-more', box);
    if (fm2) fm2.onclick = function () {
      var I = window.I18n;
      UI.menu(I.t('更多筛选'), [
        { icon: 'person', label: I.t('指派给我的'), key: 'assignee:@me' },
        { icon: 'mention', label: I.t('提及我的'), key: 'mentions:@me' },
        { icon: 'tag', label: I.t('没有标签'), key: 'no:label' },
        { icon: 'person', label: I.t('没有指派人'), key: 'no:assignee' },
        { icon: 'milestone', label: I.t('没有里程碑'), key: 'no:milestone' },
        { icon: 'issue-closed', label: I.t('已关闭的'), key: 'is:closed' },
        { icon: 'comment', label: I.t('评论最多'), key: 'sort:comments-desc' }
      ]).then(function (k) { if (k) openIssueSearch(repo, ctx, k === 'assignee:@me'
        ? 'assignee:' + ((window.Session && window.Session.user && window.Session.user.login) || '@me')
        : k === 'mentions:@me'
          ? 'mentions:' + ((window.Session && window.Session.user && window.Session.user.login) || '@me') : k); });
    };
    var fc = UI.$('#f-clear', box);
    if (fc) fc.onclick = function () {
      var q = Object.assign({}, ctx.query); delete q.labels; delete q.assignee; delete q.milestone;
      window.Router.go(base + '?' + qs(q));
    };
  }
  /* ============ 议题全文搜索（官方 /issues?q= 走 /search/issues） ============
   * 列表页原来的 /repos/.../issues 只认 labels/assignee/milestone/creator/state，
   * 关键词、mentions、no:label 这些官方搜索语法它全都不收。这里补一条专用通道。 */
  function runIssueSearch(repo, kw) {
    var q = 'repo:' + repo.full_name + ' is:issue ' + String(kw || '').trim();
    return window.API.get('/search/issues',
      { q: q, per_page: 30, sort: 'updated', order: 'desc' }, { noLog: true })
      .then(function (r) { return (r.data && r.data.items) || []; });
  }
  function openIssueSearch(repo, ctx, preset) {
    var I = window.I18n, root = document.getElementById('sheet-root');
    var login = (window.Session && window.Session.user && window.Session.user.login) || '';
    var quick = [
      { k: 'author:' + login, n: I.t('我创建的') }, { k: 'mentions:' + login, n: I.t('提及我的') },
      { k: 'no:assignee', n: I.t('未指派') }, { k: 'no:label', n: I.t('无标签') },
      { k: 'no:milestone', n: I.t('无里程碑') }, { k: 'is:closed', n: I.t('已关闭的') }
    ];
    UI.sheet({
      title: I.t('搜索议题'), full: true,
      body: UI.field({ label: I.t('关键词 / GitHub 搜索语法'),
          control: UI.input({ id: 'isq', value: preset || '', placeholder: 'crash label:bug in:title' }) }) +
        '<div class="chips" style="padding:4px 0 10px">' + quick.map(function (o) {
          return '<span class="chip" data-q="' + U.esc(o.k) + '">' + U.esc(o.n) + '</span>';
        }).join('') + '</div>' +
        '<div id="isres" class="list"><div class="muted tiny" style="padding:10px">' + I.t('输入关键词后点「搜索」') + '</div></div>',
      foot: UI.sheetFoot({ cancel: I.t('关闭'), ok: I.t('搜索') }),
      onMount: function () {
        var inp = root.querySelector('#isq'), box = root.querySelector('#isres');
        function go() {
          box.innerHTML = '<div style="padding:12px"><div class="spinner"></div></div>';
          runIssueSearch(repo, inp.value).then(function (items) {
            if (!box.isConnected) return;
            box.innerHTML = items.length
              ? items.map(function (x) { return issueRow(x, repo, false); }).join('')
              : '<div class="muted tiny" style="padding:14px">' + I.t('没有匹配的议题') + '</div>';
            window.bindRepoCards(box);
            UI.$$('[data-go]', box).forEach(function (b) {
              b.onclick = function () { UI.closeSheet(); window.Router.go(b.getAttribute('data-go')); };
            });
          }).catch(function (e) {
            box.innerHTML = '<div class="muted tiny" style="padding:14px">' + I.t('搜索失败：') + U.esc(e.message || '') + '</div>';
          });
        }
        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        root.querySelector('[data-yes]').onclick = go;
        inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); go(); } };
        UI.$$('[data-q]', root).forEach(function (c) {
          c.onclick = function () {
            var v = c.getAttribute('data-q');
            inp.value = (inp.value + ' ' + v).trim();
            go();
          };
        });
        if (preset) go();
      }
    });
  }

  function qs(o) {
    return Object.keys(o).filter(function (k) { return o[k]; }).map(function (k) { return k + '=' + encodeURIComponent(o[k]); }).join('&');
  }
  window.qs = qs;

  function issueRow(it, repo, isPR) {
    var num = isPR ? 'pull/' + it.number : 'issues/' + it.number;
    return '<button class="list-row" data-go="/' + U.esc(repo.full_name) + '/' + num + '">' +
      '<span style="margin-top:2px;color:' + (isPR ? (it.merged ? 'var(--done)' : it.state === 'open' ? 'var(--success)' : 'var(--danger)') : (it.state === 'open' ? 'var(--success)' : 'var(--done)')) + '">' +
      window.icon(isPR ? (it.merged ? 'git-merge' : it.draft ? 'git-pull-request-draft' : 'git-pull-request') : (it.state === 'open' ? 'issue-opened' : 'issue-closed'), 16) + '</span>' +
      '<span class="row-main"><span class="row-title tr-body">' + U.esc(it.title) + '</span>' +
      '<span class="row-desc">#' + it.number + ' ' + (it.state === 'open' ? window.I18n.t('由') : window.I18n.t('由')) + ' ' + U.esc((it.user && it.user.login) || '') + ' ' + (it.state === 'open' ? window.I18n.t('创建于') : window.I18n.t('创建于')) + ' ' + U.timeAgo(it.created_at) + '</span>' +
      (it.labels && it.labels.length ? '<span class="rowflex wrap mt8">' + it.labels.map(function (l) {
        return '<span class="label" style="' + U.labelStyle(l.color) + '">' + U.esc(l.name) + '</span>';
      }).join('') + '</span>' : '') +
      '<span class="row-meta">' +
      (it.comments ? '<span>' + window.icon('comment', 12) + it.comments + '</span>' : '') +
      (it.assignee ? '<span>' + window.icon('person', 12) + U.esc(it.assignee.login) + '</span>' : '') +
      (it.milestone ? '<span>' + window.icon('milestone', 12) + U.esc(it.milestone.title) + '</span>' : '') +
      '</span></span></button>';
  }
  window.issueRow = issueRow;

  /**
   * 议题 / PR 列表的分页加载 —— **滚到底自动加载**，没有「加载更多」按钮。
   *
   * 列表末尾放一个哨兵，快划到它（提前 PRELOAD_PX 像素）就自动拉下一页
   * 追加到末尾，感知上是无缝的。到底了底部给一句「已加载全部 N 条」。
   *
   * 早期版本只拉第一页；后来做成「加载更多」按钮；现在按用户要求去掉按钮，
   * 改成滚动自动加载。
   *
   * isPR=false 走 /issues 接口，需要过滤掉 pull_request（/issues 会把 PR 也带回来）；
   * isPR=true 走 /pulls 接口，返回的全是 PR，不过滤。
   */
  /**
   * PR 列表空态的「其实有，只是不在这个档位」提示。
   * 只查一次 state=all&per_page=1，用 Link 头拿总数；DOM 若已被下一次
   * render 换掉就什么都不做。UI.empty 的 desc 会转义，所以提示用
   * appendChild 挂 DOM，不塞 HTML 字符串。
   */
  /** 从 per_page=1 的响应里读出总条数：Link 里 rel="last" 的页码，没有就数本页 */
  function pullTotalFrom(r) {
    var last = r && r.link && r.link.last;
    if (last) {
      var m = last.match(/[?&]page=(\d+)/);
      if (m) return parseInt(m[1], 10) || 0;
    }
    return (r && r.data && r.data.length) || 0;
  }

  function prEmptyHint(b, repo, ctx) {
    var cur = (ctx && ctx.query && ctx.query.state) || 'open';
    if (cur === 'all') return;                 // 已经是「全部」还空 = 真没有
    var hint = document.createElement('div');
    hint.className = 'pr-empty-hint';
    hint.style.cssText = 'padding:0 16px 14px;text-align:center;font-size:12px;' +
      'color:var(--fg-muted);line-height:1.6';
    hint.textContent = '';   // 没结果就不留痕，避免闪一句「正在检查」
    b.appendChild(hint);
    /* 顶栏角标取消后不再有「已经数好的总数」，这里自己探一次
       （per_page=1 + Link 的 last 页码，缓存 30 秒）。
       档位为「待处理」却空 = 待处理确实是 0；档位为「已完成」却空 = 全部还开着。
       两种都能直接推出来，不用再猜。 */
    window.API.get('/repos/' + repo.full_name + '/pulls',
      { state: 'all', per_page: 1 }, { cache: 30000 }).then(function (r) {
      return { total: pullTotalFrom(r) };
    }).then(function (res) {
      var total = res.total;
      if (!total || !b.contains(hint)) return;
      var open = cur === 'closed' ? total : 0;
      var closed = cur === 'closed' ? 0 : total;
      var bits = [];
      if (open > 0) bits.push(window.I18n.t('待处理 ') + open);
      if (closed > 0) bits.push(window.I18n.t('已完成 ') + closed);
      hint.innerHTML = '';
      var line = document.createElement('div');
      line.textContent = window.I18n.t('本仓库共有 ') + total +
        window.I18n.t(' 条拉取请求') + (bits.length ? '（' + bits.join(' · ') + '）' : '') +
        window.I18n.t('，当前筛选下没有可显示的。');
      hint.appendChild(line);
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:8px;justify-content:center;margin-top:9px;flex-wrap:wrap';
      [['all', window.I18n.t('查看全部')], ['closed', window.I18n.t('查看已完成')]].forEach(function (x) {
        var btn = document.createElement('button');
        btn.className = 'btn sm';
        btn.textContent = x[1];
        btn.onclick = function () {
          /* 只带 state：清掉标签/里程碑/指派等残留筛选，
             否则切过去仍可能被旧条件过滤成空 */
          var q = { state: x[0] };
          window.Router.go('/' + repo.full_name + '/pulls?' + qs(q));
        };
        row.appendChild(btn);
      });
      hint.appendChild(row);
    })['catch'](function () {
      if (b.contains(hint)) hint.textContent = '';
    });
  }

  function issueListWithPaging(repo, ctx, box, listId, isPR) {
    var ep = '/repos/' + repo.full_name + (isPR ? '/pulls' : '/issues');
    var st = { page: 1, items: [], done: false, loading: false, autoFrom: 1, autoFill: 0 };
    /* 底部哨兵的观察器 / 滚动监听句柄，render 重建 DOM 时要先拆再装 */
    var observer = null;
    var scrollHost = null;
    var onScroll = null;

    /**
     * 找到列表真正所在的滚动容器（一般是 #view）。
     *
     * 不能写死 window —— 这个 App 的页面是在 #view 这个内部容器里滚的
     * （#app 是 100dvh 的 flex 列，#view flex:1 + overflow-y:auto），
     * window 本身根本不滚。写死 window 的话滚动监听永远不触发。
     */
    function scrollRoot() {
      var n = box;
      try {
        while (n && n !== document.body && n !== document.documentElement) {
          var cs = window.getComputedStyle(n);
          if (cs && (cs.overflowY === 'auto' || cs.overflowY === 'scroll')) return n;
          n = n.parentElement;
        }
      } catch (e) {
     }
      return null;
    }

    function teardownSentinel() {
      if (observer) { try { observer.disconnect(); } catch (e) {
     } observer = null; }
      if (scrollHost && onScroll) {
        try { scrollHost.removeEventListener('scroll', onScroll); } catch (e) {
     }
        scrollHost = null; onScroll = null;
      }
    }

    function render() {
      var b = UI.$('#' + listId, box);
      if (!b) { teardownSentinel(); return; }
      if (!st.items.length) {
        b.innerHTML = isPR
          ? UI.empty('git-pull-request', window.I18n.t("没有符合条件的拉取请求"), '')
          : UI.empty('issue-opened', window.I18n.t("没有符合条件的议题"), window.I18n.t("试试切换筛选条件"));
        /* AJ26：PR 列表空但本仓库其实有 PR（都已完成/已合并）时，
           旧版只留一句「没有符合条件的」，看起来像页面坏了。
           补一句真实总数，并给「查看全部 / 查看已完成」一键切换。 */
        if (isPR) prEmptyHint(b, repo, ctx);
        teardownSentinel();
        return;
      }
      var noun = isPR ? window.I18n.t('拉取请求') : window.I18n.t('议题');
      var rows = '<div class="list">' + st.items.map(function (i) { return issueRow(i, repo, isPR); }).join('') + '</div>';
      var tail;
      if (st.done) {
        /* 到底了：给一个交代，让人知道确实加载完了、不是卡住。 */
        tail = window.I18n.t('<div class="list-end">已加载全部 ') + st.items.length + window.I18n.t(' 条') + noun + '</div>';
      } else if (st.failed) {
        /* 后续某页失败：已加载的保留，给一个重试入口。
           这不是「加载更多」按钮 —— 只在失败时出现。 */
        tail = '<button class="list-retry" id="' + listId + '-retry">' + window.I18n.t('加载失败，点此重试') + '</button>';
      } else {
        /* 哨兵：滚到它附近就自动拉下一页。平时只有一行「加载中…」。 */
        tail = '<div class="list-sentinel" id="' + listId + '-sentinel">' +
          '<span class="list-loading">' +
          (st.loading ? window.I18n.t('<i class="spinner"></i>加载中…') : '') + '</span></div>';
      }
      b.innerHTML = rows + tail;
      window.bindRepoCards(b);
      bindIssueLongPress(b, st.items, repo, isPR);

      var rb = UI.$('#' + listId + '-retry', box);
      if (rb) rb.onclick = function () { st.failed = false; loadNext(); };

      watchSentinel();
    }

    /**
     * 盯住底部哨兵：快划到它（提前 PRELOAD_PX）就自动拉下一页。
     *
     * 用 IntersectionObserver 而不是 scroll 事件 —— 后者每帧都要读
     * scrollTop 触发重排，长列表下明显掉帧。
     */
    function watchSentinel() {
      teardownSentinel();
      if (st.done || st.failed) return;
      var sen = UI.$('#' + listId + '-sentinel', box);
      if (!sen) return;

      var root = scrollRoot();
      if (window.IntersectionObserver && root) {
        observer = new window.IntersectionObserver(function (entries) {
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].isIntersecting) { loadNext(); break; }
          }
        }, { root: root, rootMargin: '0px 0px ' + PRELOAD_PX + 'px 0px' });
        observer.observe(sen);
        maybeFill();
        return;
      }
      /* 老 WebView 没有 IntersectionObserver：退回 scroll 监听 */
      var host = root || window;
      onScroll = function () {
        var r = sen.getBoundingClientRect();
        var vh = (host === window ? window.innerHeight : host.clientHeight) || 0;
        if (r.top - vh < PRELOAD_PX) loadNext();
      };
      scrollHost = (host === window) ? null : host;
      (scrollHost || window).addEventListener('scroll', onScroll, { passive: true });
      maybeFill();
    }

    /**
     * 首屏内容不够高时根本不会滚动，哨兵一直停在视口里 ——
     * 光靠观察器不会触发（它只在**进入**视口时回调）。
     * 所以主动补一页，直到把屏幕填满或确认到底。
     *
     * 带 AUTO_FILL_MAX 上限：接口异常（一直返回满页却全是 PR）时不至于
     * 把流量和电量打光。
     */
    function maybeFill() {
      if (st.done || st.failed || st.loading) return;
      if (st.autoFill >= AUTO_FILL_MAX) return;
      var host = scrollRoot();
      if (!host) return;
      /* 已经能滚了（内容超过一屏）就交给滚动去触发，别自作主张 */
      if (host.scrollHeight > host.clientHeight + 40) return;
      st.autoFill++;
      loadNext();
    }

    function loadPage(pageNum) {
      /* 页面已经被切走了（用户点了别的 tab）：停止加载，别再往一个
         脱离文档的容器里写东西。观察器也顺手拆掉。 */
      try { if (!document.body.contains(box)) { teardownSentinel(); return; } } catch (e) {
     }

      st.loading = true;
      st.failed = false;
      var p = issueParams(ctx, isPR, pageNum);
      return window.API.get(ep, p).then(function (r) {
        /*
          ⚠️ 这里是「议题只能显示 29 条」的根因，别再改回去。

          /issues 接口会把**拉取请求一起带回来**，所以要在客户端过滤掉
          pull_request。以前是这么写的：

              arr = arr.filter(!pull_request);
              if (arr.length < ISSUE_PAGE_SIZE) st.done = true;   // ← 错

          服务端一页给 30 条，里面混着 1 个 PR，过滤后剩 29 ——
          29 < 30 就被判成「到底了」，「加载更多」按钮消失。
          于是后面几十条议题永远加载不出来。

          那些 PR 是**我们自己扔掉的**，不代表服务端没数据了。
          判断「还有没有下一页」必须用**过滤前**的原始条数。
        */
        var raw = r.data || [];
        var arr = raw;
        if (!isPR) arr = raw.filter(function (i) { return !i.pull_request; });
        st.items = st.items.concat(arr);
        st.page = pageNum;

        /* 服务端还有没有下一页：看过滤前的条数 */
        var serverHasMore = raw.length >= ISSUE_PAGE_SIZE;
        if (!serverHasMore) {
          st.done = true;
          st.loading = false;
          render();
          return;
        }

        /*
          这一页服务端是满的，但过滤后一条都没剩下（整页都是 PR）。
          直接 render 的话用户点「加载更多」会毫无反应 —— 明明还有数据。
          所以自动接着拉下一页，直到拉到内容或确认到底。

          带一个次数上限：接口异常（比如服务端一直返回满页但都是 PR）
          时不至于把用户的流量和电量打光。
        */
        if (arr.length === 0 && pageNum - st.autoFrom < MAX_EMPTY_PAGES) {
          return loadPage(pageNum + 1);
        }
        st.loading = false;
        render();
      }).catch(function (e) {
        st.loading = false;
        var b = UI.$('#' + listId, box);
        if (b && st.items.length === 0) {
          /* 第一页就挂了：显示错误框 */
          teardownSentinel();
          b.innerHTML = UI.errorBox(e);
        } else {
          /* 已经加载了几页，后续某页挂了：保留已加载的，给一个重试入口 */
          st.failed = true;
          render();
        }
      });
    }

    function loadNext() {
      if (st.loading || st.done) return;
      st.autoFrom = st.page + 1;      // 新的一轮「连续空页」计数从这里起算
      loadPage(st.page + 1);
    }

    /* 初始渲染骨架，再拉第一页 */
    var b = UI.$('#' + listId, box);
    if (b) b.innerHTML = UI.skeleton(4);
    loadPage(1);
  }

  function tabIssues(repo, ctx, box) {
    box.innerHTML = listFilterBar(repo, ctx, false, box) + '<div id="ilist"></div>';
    bindFilters(repo, ctx, false, box);
    issueListWithPaging(repo, ctx, box, 'ilist', false);
  }

  function tabPulls(repo, ctx, box) {
    box.innerHTML = listFilterBar(repo, ctx, true, box) + '<div id="plist"></div>';
    bindFilters(repo, ctx, true, box);
    issueListWithPaging(repo, ctx, box, 'plist', true);
  }

  /**
   * 议题 / PR 列表条目的长按绑定（两 tab 共用）。
   * 与发布列表同款：点一下照常进详情，长按 550ms 出管理菜单。
   *
   * ⚠️ GitHub 平台**没有删除议题/PR 的接口**（连作者、仓库 owner 都不行，
   * 只能联系 GitHub 支持），所以菜单里给的是「关闭 / 重新打开」，
   * 不摆一个点了必然 404 的假「删除」。
   */
  function bindIssueLongPress(hostEl, list, repo, isPR) {
    UI.$$('.list .list-row', hostEl).forEach(function (el, i) {
      var it = list[i];
      if (!it) return;
      var wasLong = UI.bindLongPress(el, function () { issueRowMenu(it, repo, isPR); }, 550);
      /* 长按松手带出的合成 click：吞掉，不然 data-go 委托会把页面跳走 */
      el.addEventListener('click', function (e) {
        if (wasLong()) { e.stopPropagation(); e.preventDefault(); }
      });
    });
  }

  /** 长按某条议题 / PR：打开 / 关闭或重开 / 复制链接 */
  function issueRowMenu(it, repo, isPR) {
    var noun = isPR ? window.I18n.t('拉取请求') : window.I18n.t('议题');
    var isOpen = it.state === 'open';
    UI.menu((isPR ? '#' : '#') + it.number + ' ' + noun, [
      { icon: isPR ? 'git-pull-request' : 'issue-opened', label: window.I18n.t('打开') + noun, key: 'open' },
      { icon: isOpen ? 'issue-closed' : 'issue-opened',
        label: isOpen ? window.I18n.t('关闭') + noun : window.I18n.t('重新打开') + noun, key: 'toggle' },
      '-',
      { icon: 'link', label: window.I18n.t('复制链接'), key: 'link' }
    ]).then(function (k) {
      if (!k) return;
      var seg = isPR ? 'pull' : 'issues';
      if (k === 'open') return window.Router.go('/' + repo.full_name + '/' + seg + '/' + it.number);
      if (k === 'link') {
        var url = 'https://github.com/' + repo.full_name + '/' + seg + '/' + it.number;
        return UI.copy(url, window.I18n.t('链接已复制'));
      }
      if (k === 'toggle') {
        var want = isOpen ? 'closed' : 'open';
        UI.loading(true);
        /* 议题与 PR 都能走 /issues/{number} 改状态 */
        window.API.patch('/repos/' + repo.full_name + '/issues/' + it.number, { state: want })
          .then(function () {
            UI.loading(false);
            UI.toast(isOpen ? noun + window.I18n.t('已关闭') : noun + window.I18n.t('已重新打开'));
            window.App.invalidate('/repos/' + repo.full_name + '/issues');
            window.Router.reload();
          })
          .catch(function (e) {
            UI.loading(false);
            UI.toast((e.status === 403 ? window.I18n.t("没有权限：需要作者本人或仓库写权限。") : window.I18n.t('操作失败：')) + e.message);
          });
      }
    });
  }

  /* ============ Actions ============ */

  /** 状态筛选的合法值：分段控件能产生的就这三项，再加"全部" */
  var RUN_STATUSES = ['all', 'success', 'failure', 'in_progress'];

  /**
   * 把 ?status= 收敛到合法值。
   * 链接里可能混进别的值（手敲的、旧版本分享出去的、别的客户端生成的），
   * GitHub 遇到不认识的 status 会直接回 422，整页变成一个报错框，
   * 所以认不出的值一律退回"全部"，而不是原样透传。
   */
  function normStatus(s) {
    return RUN_STATUSES.indexOf(s) >= 0 ? s : 'all';
  }

  /**
   * 把 ?wf= 收敛到合法值：工作流 id（纯数字）或工作流文件名（xxx.yml）。
   * 它会被拼进接口路径里，放开的话等于让用户控制一段 URL 路径。
   */
  function normWf(w) {
    if (!w || w === 'all') return '';
    if (/^\d{1,20}$/.test(w)) return w;
    if (/^[\w.\- ]+\.(yml|yaml)$/.test(w)) return w;
    return '';
  }

  /** 把 Actions 接口的报错翻成人话 */
  function actionErr(e) {
    if (e && e.status === 403) return window.I18n.t("没有权限（需要对该仓库的写权限）");
    if (e && e.status === 404) return window.I18n.t("运行记录不存在或已被删除");
    if (e && e.status === 409) return window.I18n.t("该运行正在进行中，先取消再删除");
    return (e && e.message) || window.I18n.t('操作失败');
  }

  /**
   * 删除一次运行记录（连同它的日志与产物）。
   * 对应 DELETE /repos/{o}/{r}/actions/runs/{run_id}，需要写权限。
   * full 传 "owner/repo" 字符串，方便详情页也复用。
   */
  function deleteRun(full, runId, after) {
    // 整条链 return 出去：调用方（详情页、行尾菜单）才知道什么时候可以刷新
    return UI.confirm(window.I18n.t('删除运行记录'),
      window.I18n.t("将删除这次运行及其日志、产物，删除后无法恢复。确定删除？"),
      window.I18n.t('删除'), true).then(function (ok) {
      if (!ok) return false;
      UI.loading(true);
      return window.API.del('/repos/' + full + '/actions/runs/' + runId).then(function () {
        UI.loading(false);
        UI.toastOk(window.I18n.t("运行记录已删除"));
        if (after) after();
        return true;
      });
    }).catch(function (e) {
      UI.loading(false);
      UI.toast(window.I18n.t('删除失败：') + actionErr(e));
      return false;   // 失败已经提示过了，不再往外抛
    });
  }
  window.actionsDeleteRun = deleteRun;

  /** 单条运行记录的操作菜单（行尾 ⋮ 触发） */
  function openRunMenu(full, runId, after) {
    return UI.menu(window.I18n.t("运行记录"), [
      { icon: 'trash', label: window.I18n.t('删除运行记录'), key: 'del' },
      { icon: 'link-external', label: window.I18n.t('在浏览器打开'), key: 'web' }
    ]).then(function (k) {
      if (k === 'del') return deleteRun(full, runId, after);
      if (k === 'web') {
        var u = 'https://github.com/' + full + '/actions/runs/' + runId;
        window.openWeb(u);
      }
    });
  }

  function tabActions(repo, ctx, box) {
    var canRun = canPush(repo);
    var full = repo.full_name;
    var status = normStatus(ctx.query.status);
    var wf = normWf(ctx.query.wf);   // 选中的工作流 id 或文件名（空 = 全部）
    var epoch = window.Router.viewEpoch;
    var autoT = 0, secT = 0;

    /* 官网这一页在运行中会自己往下走：列表状态从「排队」变「运行中」、再变
       成功/失败，用时也一秒一秒往上加。以前这里是定格的，只能下拉重载。
       有活着（queued / in_progress …）的运行记录时才轮询 —— 没有运行中的
       记录就停表，别在没人跑的时候还一直发请求。 */
    function isLiveRun(r) {
      var st = r && r.status;
      return st === 'queued' || st === 'in_progress' || st === 'waiting' || st === 'requested' || st === 'pending';
    }
    function elapsedText(a) {
      if (!a) return '';
      var s = Math.round((Date.now() - Date.parse(a)) / 1000);
      if (!isFinite(s) || s < 0) return '';
      if (s < 60) return s + 's';
      var m = Math.floor(s / 60);
      if (m < 60) return m + 'm' + (s % 60) + 's';
      return Math.floor(m / 60) + 'h' + (m % 60) + 'm';
    }
    function stopAuto() {
      if (autoT) { clearInterval(autoT); autoT = 0; }
      if (secT) { clearInterval(secT); secT = 0; }
    }
    function armAuto(runs) {
      var live = runs.filter(isLiveRun);
      if (!live.length) { stopAuto(); return; }
      /* 列表：5 秒重画一次（状态、颜色、用时）；另有一个 1 秒一跳的本地
         计时器只改「已用时」那几个字，不发请求。 */
      if (!autoT) autoT = setInterval(function () {
        if (document.hidden) return;
        if (epoch !== window.Router.viewEpoch || !UI.$('#alist', box)) { stopAuto(); return; }
        paint();
      }, 5000);
      if (!secT) secT = setInterval(function () {
        if (document.hidden) return;
        UI.$$('[data-elapsed]', box).forEach(function (el) {
          el.textContent = elapsedText(el.getAttribute('data-elapsed'));
        });
      }, 1000);
    }

    // 状态 / 工作流两个筛选都塞进 query，返回、分享链接都能还原
    function urlFor(st, w) {
      var q = [];
      if (st && st !== 'all') q.push('status=' + encodeURIComponent(st));
      if (w && w !== 'all') q.push('wf=' + encodeURIComponent(w));
      return '/' + full + '/actions' + (q.length ? '?' + q.join('&') : '');
    }

    box.innerHTML = '<div style="padding:10px 12px 4px">' +
      UI.seg('aseg', [{ key: 'all', label: window.I18n.t('全部') }, { key: 'success', label: window.I18n.t("成功") }, { key: 'failure', label: window.I18n.t('失败') }, { key: 'in_progress', label: window.I18n.t("运行中") }], status) +
      '<button class="btn block mt8" id="wffilter">' + window.icon('workflow', 15) +
        ' <span id="wfname">' + window.I18n.t('工作流：') + window.I18n.t('全部') + '</span> ' +
        window.icon('chevron-down', 14) + '</button>' +
      (canRun ? '<button class="btn primary block mt8" id="runwf">' + window.icon('zap', 15) + ' ' + window.I18n.t('手动触发工作流') + '</button>' : '') +
      '</div><div id="alist">' + UI.skeleton(4) + '</div>';

    UI.$$('#aseg button', box).forEach(function (b) {
      b.onclick = function () { window.Router.go(urlFor(b.getAttribute('data-v'), wf)); };
    });
    var runBtn = UI.$('#runwf', box);
    if (runBtn) runBtn.onclick = function () { triggerWorkflow(repo); };

    /* 工作流筛选：拉一次工作流清单，选中后按它的 id 过滤运行记录。
       注意 /actions/runs 本身不支持按工作流过滤，得走
       /actions/workflows/{id}/runs 这个端点。 */
    var wfBtn = UI.$('#wffilter', box);
    window.API.get('/repos/' + full + '/actions/workflows', { per_page: 100 }, { cache: 300000 })
      .then(function (r) {
        var wfs = (r.data && r.data.workflows) || [];
        if (wf) {
          var cur = null;
          for (var i = 0; i < wfs.length; i++) if (String(wfs[i].id) === String(wf)) cur = wfs[i];
          var nEl = UI.$('#wfname', box);
          if (cur && nEl) nEl.textContent = window.I18n.t("工作流：") + (cur.name || cur.path);
        }
        if (!wfs.length) { if (wfBtn) wfBtn.disabled = true; return; }
        wfBtn.onclick = function () {
          var items = [{ key: 'all', label: window.I18n.t("全部工作流"), icon: 'workflow' }];
          wfs.forEach(function (w) {
            items.push({ key: String(w.id), label: w.name || w.path, value: w.path, icon: w.state === 'active' ? 'play' : 'skip' });
          });
          UI.menu(window.I18n.t("按工作流筛选"), items).then(function (k) {
            if (k == null) return;
            window.Router.go(urlFor(status, k === 'all' ? '' : k));
          });
        };
      })
      .catch(function () {
        if (wfBtn) wfBtn.onclick = function () { UI.toast(window.I18n.t("工作流列表读取失败")); };
      });

    function paint() {
      var p = { per_page: 30 };
      if (status !== 'all') p.status = status;
      var ep = wf
        ? '/repos/' + full + '/actions/workflows/' + encodeURIComponent(wf) + '/runs'
        : '/repos/' + full + '/actions/runs';
      /* revalidate：自动刷新每拍都真问一次，但带 If-None-Match ——
         没变就是 304，不占配额（见 api.js 条件请求那段）。 */
      return window.API.get(ep, p, { cache: 60000, revalidate: true }).then(function (r) {
        var runs = (r.data && r.data.workflow_runs) || [];
        var b = UI.$('#alist', box); if (!b) return;
        if (!runs.length) {
          b.innerHTML = UI.empty('workflow', window.I18n.t("暂无运行记录"),
            wf ? window.I18n.t("这个工作流还没有运行记录") : window.I18n.t("仓库启用 Actions 后，运行记录会显示在这里"));
          return;
        }
        b.innerHTML = '<div class="list">' + runs.map(function (run) {
          var st = run.conclusion || run.status;
          var live = isLiveRun(run);
          var color = st === 'success' ? 'var(--success)' : st === 'failure' ? 'var(--danger)' : st === 'in_progress' || st === 'queued' ? 'var(--attention)' : 'var(--fg-muted)';
          var ico = st === 'success' ? 'check-circle-fill' : st === 'failure' ? 'x-circle-fill' : st === 'in_progress' ? 'play' : st === 'cancelled' ? 'skip' : 'dot-fill';
          return '<button class="list-row" data-go="/' + U.esc(full) + '/actions/' + run.id + '">' +
            '<span style="color:' + color + ';margin-top:3px">' + window.icon(ico, 16) + '</span>' +
            '<span class="row-main"><span class="row-title">' + U.esc(run.display_title || run.name) + '</span>' +
            '<span class="row-desc">' + U.esc(run.name || '') + ' · ' + U.esc(run.head_branch || '') + '</span>' +
            '<span class="row-meta"><span>' + U.timeAgo(run.created_at) + '</span>' +
            (live ? '<span data-elapsed="' + U.esc(run.run_started_at || run.created_at) + '">' +
              elapsedText(run.run_started_at || run.created_at) + '</span>' : '') +
            '<span class="mono">' + U.esc((run.head_sha || '').substring(0, 7)) + '</span>' +
            '<span># ' + run.run_number + '</span></span></span>' +
            (canRun ? '<span class="row-side"><span class="icon-btn" data-rmenu="' + run.id + '" role="button" aria-label="' + U.esc(window.I18n.t('更多操作')) + '">' + window.icon('kebab-horizontal', 16) + '</span></span>' : '') +
            '</button>';
        }).join('') + '</div>';

        /* 行尾 ⋮ 自己处理点击：全局 data-go 委托跑在捕获阶段，冒泡的
           stopPropagation 拦不住它。按 App 的约定给每行绑 onclick 并置 __bound，
           让全局委托跳过，由这里区分「点行进详情 / 点 ⋮ 开菜单」。 */
        if (canRun) UI.$$('.list-row', b).forEach(function (row) {
          var dest = row.getAttribute('data-go');
          row.__bound = true;
          row.onclick = function (e) {
            var el = e.target;
            var hit = el && el.closest ? el.closest('[data-rmenu]') : null;
            e.preventDefault();
            if (hit) openRunMenu(full, hit.getAttribute('data-rmenu'), paint);
            else if (dest) window.Router.go(dest);
          };
        });
        window.bindRepoCards(b);
        armAuto(runs);
      }).catch(function (e) {
        var b = UI.$('#alist', box); if (b) b.innerHTML = UI.errorBox(e);
        stopAuto();
      });
    }
    return paint();
  }

  /* ============ 手动触发工作流（workflow_dispatch） ============ */
  /**
   * 官网在 Actions 页右上角提供「Run workflow」。
   * 只有声明了 workflow_dispatch 的工作流才能手动触发，这里先筛选再让用户选分支。
   */
  function triggerWorkflow(repo) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    UI.loading(true);
    window.API.get('/repos/' + repo.full_name + '/actions/workflows', { per_page: 100 })
      .then(function (r) {
        UI.loading(false);
        var all = (r.data && r.data.workflows) || [];
        var list = all.filter(function (w) { return w.state === 'active'; });
        // 仓库还没有工作流：手动触发没东西可触发，说清差什么，别把人丢进死路
        if (!list.length) return UI.toast(window.I18n.t("这个仓库还没有可手动触发的工作流，需先在 .github/workflows 里添加配置"));
        pickWorkflow(repo, list);
      })
      .catch(function (e) {
        UI.loading(false);
        UI.toast(window.I18n.t("加载工作流失败：") + e.message);
      });
  }

  function pickWorkflow(repo, list) {
    /* 和全局列表同一套：.list > .list-row，类的尺寸 15、行尾箭头 16 并且包在
       .row-acts 里（.list-row 是 align-items:flex-start，裸图标会吊在顶上，
       .row-acts 自带 align-self:center）；说明文字走 .row-desc 的 13px，
       不再套 .tiny 把路径缩成 12px。工作流通常只有几条，弹层按内容长，
       不用 full —— 三行列表铺满一屏是空的。 */
    var body = '<div class="muted tiny" style="margin-bottom:10px">' +
        window.I18n.t('选择一个工作流，然后指定在哪个分支上构建。') + '</div>' +
      '<div class="list">' + list.map(function (w) {
        return '<button class="list-row" data-wf="' + U.esc(w.id) + '" data-wn="' + U.esc(w.name || '') +
          '" data-wp="' + U.esc(w.path || '') + '">' +
          window.icon('workflow', 15) +
          '<span class="row-main"><span class="row-title">' + U.esc(w.name || w.path) + '</span>' +
          '<span class="row-desc mono">' + U.esc(w.path || '') + '</span></span>' +
          '<span class="row-acts">' + window.icon('chevron-right', 16) + '</span></button>';
      }).join('') + '</div>';
    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: window.I18n.t('触发构建'), body: body,
      onMount: function () {
        UI.$$('[data-wf]', root).forEach(function (b) {
          b.onclick = function () {
            pickBranchAndRun(repo, b.getAttribute('data-wf'), b.getAttribute('data-wn'), b.getAttribute('data-wp'));
          };
        });
      }
    });
  }

  function pickBranchAndRun(repo, wfId, wfName, wfPath) {
    UI.loading(true);
    window.API.get('/repos/' + repo.full_name + '/branches', { per_page: 100 })
      .then(function (r) {
        UI.loading(false);
        var branches = r.data || [];
        var names = branches.map(function (x) { return x.name; });
        if (names.indexOf(repo.default_branch) < 0) names.unshift(repo.default_branch);
        var body =
          window.I18n.t('<div class="field"><label>工作流</label>') +
          '<div class="del-target">' + window.icon('workflow', 15) +
          '<span class="mono">' + U.esc(wfName || wfId) + '</span></div></div>' +
          window.I18n.t('<div class="field"><label>在哪个分支上构建</label>') +
          '<select class="input" id="wf-ref">' + names.map(function (n) {
            return '<option value="' + U.esc(n) + '"' + (n === repo.default_branch ? ' selected' : '') + '>' + U.esc(n) + '</option>';
          }).join('') + '</select>' +
          window.I18n.t('<div class="hint">换分支会重新读取那个分支上的工作流参数。</div></div>') +
          window.I18n.t('<div id="wf-inputs"><div class="muted tiny">正在读取这个工作流声明的参数…</div></div>') +
          window.I18n.t('<div class="hint" style="margin-top:8px">触发后 GitHub 会开始构建，完成后回到这里点开运行记录即可下载产物（APK）。</div>');
        var root = document.getElementById('sheet-root');
        var inputs = [];
        UI.sheet({
          title: window.I18n.t('触发构建'), body: body,
          foot: UI.sheetFoot({ ok: window.I18n.t('开始构建') }),
          onMount: function () {
            var sel = root.querySelector('#wf-ref');
            // 参数写在 .yml 里，不同分支可能不一样，所以换分支就重读一次
            function load() {
              var box = root.querySelector('#wf-inputs');
              if (box) box.innerHTML = window.I18n.t('<div class="muted tiny">正在读取这个工作流声明的参数…</div>');
              fetchDispatchInputs(repo, wfPath, sel.value).then(function (list) {
                inputs = list || [];
                var b = root.querySelector('#wf-inputs');
                if (!b) return;
                b.innerHTML = inputs.length
                  ? window.I18n.t('<div class="muted tiny" style="margin-bottom:2px">这个工作流声明了 ') + inputs.length + window.I18n.t(' 个参数</div>') +
                    dispatchInputsHtml(inputs)
                  : window.I18n.t('<div class="muted tiny">这个工作流没有声明参数，直接开始即可。</div>');
              });
            }
            sel.onchange = load;
            load();
            root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
            root.querySelector('[data-yes]').onclick = function () {
              var ref = root.querySelector('#wf-ref').value;
              var got = readDispatchInputs(root, inputs);
              if (got.err) return UI.toast(got.err);
              var payload = { ref: ref };
              if (inputs.length) payload.inputs = got.inputs;
              UI.loading(true);
              window.API.post('/repos/' + repo.full_name + '/actions/workflows/' + wfId + '/dispatches', payload)
                .then(function () {
                  UI.loading(false);
                  UI.closeSheet();
                  UI.toast(window.I18n.t("已触发构建，稍后刷新查看进度"));
                  window.Router.go('/' + repo.full_name + '/actions');
                  window.Router.reload();
                })
                .catch(function (e) {
                  UI.loading(false);
                  UI.toast(e.status === 404 ? window.I18n.t("该工作流不支持手动触发")
                    : e.status === 422 ? window.I18n.t("参数不对：") + e.message
                    : window.I18n.t("触发失败：") + e.message);
                });
            };
          }
        });
      })
      .catch(function (e) { UI.loading(false); UI.toast(window.I18n.t("加载分支失败：") + e.message); });
  }

  /* ---- 工作流声明的输入参数：读取、解析、渲染、回收 ---- */
  /**
   * GitHub 的 REST API 只回答「有哪些工作流、叫什么名字」，不回答它声明了哪些
   * 手动触发参数 —— /actions/workflows 的返回里压根没有 inputs 字段。
   * 于是只能把 .yml 原文取回来自己认。
   *
   * 下面这个不是通用 YAML 解析器：需要的只是「名字 / 说明 / 是否必填 / 默认值 /
   * 类型 / 选项」这几项，所以只认 on → workflow_dispatch → inputs 这一小块。
   * 认不出来就返回空数组，调用方退回「只选分支」的老行为，不会把人卡住。
   */
  function parseDispatchInputs(text) {
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');

    function isNoise(L) { return /^\s*$/.test(L) || /^\s*#/.test(L) || /^---\s*$/.test(L); }
    function indentOf(L) { var m = L.match(/^(\s*)/); return m ? m[1].length : 0; }
    // 一个块到「缩进回到同级或更外层」为止 —— YAML 就靠缩进分层
    function blockEnd(start, indent) {
      for (var j = start + 1; j < lines.length; j++) {
        if (isNoise(lines[j])) continue;
        if (indentOf(lines[j]) <= indent) return j;
      }
      return lines.length;
    }
    function findKey(from, to, key) {
      var re = new RegExp('^\\s*(["\']?)' + key + '\\1\\s*:');
      for (var j = from; j < to; j++) {
        if (isNoise(lines[j])) continue;
        if (re.test(lines[j])) return j;
      }
      return -1;
    }
    // 剥行尾注释：只在 # 不在引号里、且前面有空白时才算注释，
    // 否则 default: "v1 #2" 会被砍成 "v1
    function stripComment(s) {
      var t = String(s == null ? '' : s), out = '', q = '';
      for (var i = 0; i < t.length; i++) {
        var c = t.charAt(i);
        if (q) { out += c; if (c === q) q = ''; continue; }
        if (c === '"' || c === "'") { q = c; out += c; continue; }
        if (c === '#' && out.length && /\s/.test(out.charAt(out.length - 1))) break;
        out += c;
      }
      return out;
    }
    function unquote(s) {
      s = stripComment(s).trim();
      var q = s.charAt(0);
      if ((q === '"' || q === "'") && s.length > 1 && s.charAt(s.length - 1) === q) {
        return s.slice(1, -1).split(q + q).join(q);
      }
      return s;
    }
    function setAttr(it, key, rest) {
      if (key === 'required') it.required = /^(true|yes|on)$/i.test(unquote(rest));
      else if (key === 'default') it.default = unquote(rest);
      else if (key === 'description') it.description = unquote(rest);
      else if (key === 'type') it.type = unquote(rest) || 'string';
    }

    var i, onIdx = -1, onRe = /^\s*(["']?)on\1\s*:/;
    for (i = 0; i < lines.length; i++) {
      if (isNoise(lines[i])) continue;
      if (onRe.test(lines[i])) { onIdx = i; break; }
    }
    if (onIdx < 0) return [];

    var onInd = indentOf(lines[onIdx]);
    var onEnd = blockEnd(onIdx, onInd);
    // on: workflow_dispatch 这种简写没有参数块
    var wdIdx = findKey(onIdx + 1, onEnd, 'workflow_dispatch');
    if (wdIdx < 0) return [];
    var wdInd = indentOf(lines[wdIdx]);
    var wdEnd = blockEnd(wdIdx, wdInd);
    var inIdx = findKey(wdIdx + 1, wdEnd, 'inputs');
    if (inIdx < 0) return [];
    var inInd = indentOf(lines[inIdx]);
    var inEnd = blockEnd(inIdx, inInd);

    var out = [], cur = null, entryInd = -1;
    for (i = inIdx + 1; i < inEnd; i++) {
      var L = lines[i];
      if (isNoise(L)) continue;
      var ind = indentOf(L);
      // 列表项：options: 下面那一串 - xxx
      var lm = L.match(/^\s*-\s*(.*)$/);
      if (lm && cur && cur._inOptions) {
        cur.options.push(unquote(lm[1]));
        continue;
      }
      var m = L.match(/^\s*(?:"([^"]+)"|'([^']+)'|([^:\s]+))\s*:\s*(.*)$/);
      if (!m || ind <= inInd) continue;
      var key = m[1] || m[2] || m[3];
      var rest = m[4];
      if (entryInd < 0) entryInd = ind;
      if (cur) cur._inOptions = false;
      if (ind === entryInd) {
        cur = { name: key, description: '', required: false, default: '', type: 'string', options: [], _inOptions: false };
        out.push(cur);
        // 行内写法：name: {type: choice, default: a}
        var flow = rest.match(/^\{(.*)\}\s*$/);
        if (flow) {
          flow[1].split(',').forEach(function (kv) {
            var p = kv.match(/^\s*([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
            if (p) setAttr(cur, p[1], p[2]);
          });
        }
        continue;
      }
      if (!cur || ind <= entryInd) continue;
      if (key === 'options') {
        cur._inOptions = true;
        var seq = rest.match(/^\[(.*)\]\s*$/);
        if (seq) {
          seq[1].split(',').forEach(function (v) { if (unquote(v)) cur.options.push(unquote(v)); });
          cur._inOptions = false;
        }
        continue;
      }
      setAttr(cur, key, rest);
    }
    out.forEach(function (it) { delete it._inOptions; });
    return out;
  }

  function fetchDispatchInputs(repo, wfPath, ref) {
    var p = String(wfPath || '');
    if (!p) return Promise.resolve([]);
    var enc = p.split('/').map(encodeURIComponent).join('/');
    return window.API.get('/repos/' + repo.full_name + '/contents/' + enc, { ref: ref }, { cache: 60000 })
      .then(function (r) {
        var d = r && r.data;
        // 目录、空文件、超过 1MB 拿不到内容的情况都当「没有参数」
        if (!d || Array.isArray(d) || !d.content) return [];
        return parseDispatchInputs(U.decodeBase64(d.content));
      })
      .catch(function () { return []; });
  }

  function dispatchInputsHtml(list) {
    return list.map(function (it) {
      var id = 'wf-in-' + String(it.name).replace(/[^A-Za-z0-9_-]/g, '_');
      var hint = it.description ? '<div class="hint">' + U.esc(it.description) + '</div>' : '';
      var ctl;
      if (it.type === 'choice' && it.options.length) {
        ctl = '<select class="input" id="' + id + '">' + it.options.map(function (o) {
          return '<option value="' + U.esc(o) + '"' + (o === it.default ? ' selected' : '') + '>' + U.esc(o) + '</option>';
        }).join('') + '</select>';
      } else if (it.type === 'boolean') {
        var dflt = String(it.default || '').toLowerCase() === 'true' ? 'true' : 'false';
        ctl = '<select class="input" id="' + id + '">' +
          '<option value="true"' + (dflt === 'true' ? ' selected' : '') + '>' + window.I18n.t('是') + '</option>' +
          '<option value="false"' + (dflt === 'false' ? ' selected' : '') + '>' + window.I18n.t('否') + '</option></select>';
      } else {
        ctl = UI.input({
          id: id,
          type: it.type === 'number' ? 'number' : 'text',
          value: it.default || '',
          placeholder: it.type === 'environment' ? window.I18n.t("环境名，如 production") : undefined
        });
      }
      return '<div class="field"><label>' + U.esc(it.name) +
        (it.required ? ' <b style="color:var(--danger)">*</b>' : '') + '</label>' + ctl + hint +
        (it.type && it.type !== 'string' ? window.I18n.t('<div class="hint tiny">类型：') + U.esc(it.type) + '</div>' : '') +
        '</div>';
    }).join('');
  }

  function readDispatchInputs(root, list) {
    var obj = {}, missing = [];
    (list || []).forEach(function (it) {
      var id = 'wf-in-' + String(it.name).replace(/[^A-Za-z0-9_-]/g, '_');
      var el = root.querySelector('#' + id);
      // 参数还没渲染出来（网络慢）就点了开始：当成用默认值，别把人卡住
      var v = el ? String(el.value || '') : String(it.default || '');
      if (it.required && !v.trim()) missing.push(it.name);
      obj[it.name] = v;
    });
    if (missing.length) return { err: window.I18n.t("缺少必填参数：") + missing.join('、') };
    return { inputs: obj };
  }

  /**
   * 发布条目的菜单 —— 仓库页长按条目、发布详情页右上角 ⋮ 共用这一份。
   *
   * 头三项是「看和拿」：查看仓库 / 查看最新发布页 / 复制最新发布页地址，
   * 跟写权限无关，谁都能点；管理项只在有写权限时出现。
   * 以前整张菜单在没有写权限时只弹一句「需要仓库写权限才能管理发布」，
   * 新加的这几个查看入口也就等于点不到。
   *
   * repo 只用到 full_name / html_url（管理项还要 default_branch），
   * rel 是 release 对象，el 是列表里的那一行 —— 详情页没有行，传 null。
   */
  function relMenu(repo, rel, el) {
    var full = repo.full_name;
    var can = canPush(repo);
    var hasAssets = rel.assets && rel.assets.length > 0;
    var web = repo.html_url || ('https://github.com/' + full);

    var items = [
      { icon: 'repo', label: window.I18n.t("查看仓库"), key: 'repo' },
      { icon: 'rocket', label: window.I18n.t("查看最新发布页"), key: 'last' },
      { icon: 'copy', label: window.I18n.t("复制最新发布页地址"), key: 'copylast' },
      /* 「最新发布页」是 /releases/latest 那个端点，永远指向最新一版；
         这一条才是**手头这个版本**的地址。长按菜单与详情页 ⋮ 共用这张表，
         加一处两边都有。 */
      { icon: 'copy', label: window.I18n.t("复制此版本发布页地址"), key: 'copyver' }
    ];

    if (can) {
      items.push('-');
      /* 网页版 Releases 的铅笔（Edit release）：标签 / 标题 / 说明 / 预发布 /
         最新版 / 草稿发布，一屏全改。 */
      items.push({ icon: 'pencil', label: window.I18n.t("编辑发布详情"), key: 'edit' });
      /*
        预发布 ↔ 正式版 互转。
        草稿（draft）不给这一项：草稿压根没发布出去，改「是否预发布」没有
        意义，得先发布。本 App 的创建表单里那个「保存为草稿」管的是这一步。
      */
      if (!rel.draft) {
        items.push(rel.prerelease
          ? { icon: 'check-circle-fill', label: window.I18n.t('转为正式版'), key: 'unpre' }
          : { icon: 'alert', label: window.I18n.t('标记为预览版'), key: 'pre' });
      }
      items.push({ icon: 'upload', label: window.I18n.t("上传 APK 附件"), key: 'apk' });
      items.push({ icon: 'x', label: window.I18n.t('删除附件') + (hasAssets ? '（' + rel.assets.length + window.I18n.t(" 个）") : window.I18n.t("（暂无附件）")), key: 'delasset', disabled: !hasAssets });
      items.push('-');
      items.push({ icon: 'trash', label: window.I18n.t("删除此发布"), key: 'del' });
    }

    UI.menu(rel.name || rel.tag_name, items).then(function (k) {
      if (!k) return;
      if (k === 'repo') return window.Router.go('/' + full);
      /* latest 不是标签名，是「最新版」这个端点：P.release 对 tag === 'latest'
         有专门分支（改查 /releases/latest），站内能直接打开这一页 */
      if (k === 'last') return window.Router.go('/' + full + '/releases/latest');
      if (k === 'copylast') return UI.copy(web + '/releases/latest', window.I18n.t("已复制最新发布页地址"));
      /* 优先用接口给的 html_url（草稿/预发布也拿得到），拿不到再按标签拼 */
      if (k === 'copyver') return UI.copy(rel.html_url || (web + '/releases/tag/' + rel.tag_name),
        window.I18n.t("已复制此版本发布页地址"));
      if (k === 'edit') return editRelease(repo, rel);
      if (k === 'unpre') return setPrerelease(repo, rel, false);
      if (k === 'pre') return setPrerelease(repo, rel, true);
      if (k === 'apk') return upApkRel(repo, rel);
      if (k === 'delasset') return delAssetRel(repo, rel, el);
      if (k === 'del') return delRelease(repo, rel, el);
    });
  }

  /**
   * 预发布 ↔ 正式版 互转。
   *
   * 为什么要有它：GitHub 网页上一直能改，但本 App 的长按菜单里只有「删除」——
   * 想把预发布转正，只能回网页去点。而这事儿在手机上尤其要紧：
   * 预发布不会出现在仓库的「正式版」里，别处引用 latest 的地方也都拿不到它，
   * 不转正的话，这个版本等于只能手动翻标签才能找到。
   *
   * 只发 prerelease 一个字段：PATCH release 是局部更新，不传的字段保持原样。
   * 别手贱多传 name / tag_name —— 会把用户改过的标题冲掉，且不可逆。
   */
  function setPrerelease(repo, rel, pre) {
    UI.confirm(pre ? window.I18n.t('标记为预览版') : window.I18n.t('转为正式版'),
      pre
        ? window.I18n.t('将把 ') + rel.tag_name + window.I18n.t(" 标记为预览版。预览版不会出现在「正式版」里，需要时可再转正。")
        : window.I18n.t('将把 ') + rel.tag_name + window.I18n.t(" 转为正式版。转正后它会出现在「正式版」里，也可以作为 latest 被引用。"),
      pre ? window.I18n.t('标记') : window.I18n.t("转正")).then(function (ok) {
      if (!ok) return;
      UI.loading(true);
      window.API.patch('/repos/' + repo.full_name + '/releases/' + rel.id, { prerelease: pre })
        .then(function () {
          UI.loading(false);
          UI.toast((pre ? window.I18n.t("已标记为预览版：") : window.I18n.t("已转为正式版：")) + rel.tag_name);
          /* 先改本地对象，整页重绘前界面就是对的 */
          rel.prerelease = pre;
          try { window.App.invalidate('/repos/' + repo.full_name + '/releases'); } catch (e) {
  }
          /* latest 那条也要失效：转正后「正式版」区块读的就是它 */
          try { window.App.invalidate('/repos/' + repo.full_name + '/releases/latest'); } catch (e) {
  }
          window.Router.reload();
        })
        .catch(function (e) {
          UI.loading(false);
          UI.toast(window.I18n.t('操作失败：') + (e.status === 403 ? window.I18n.t('需要仓库写权限') : (e.message || e)));
        });
    });
  }

  /**
   * 编辑发布详情 —— 对标网页版 Releases 页的「编辑发布」。
   *
   * 网页能改的这里都给：标签、目标分支、发布标题、说明（带 Markdown 预览）、
   * 预发布、设为最新版、草稿是否现在发布。全部走 PATCH release 一个接口。
   *
   * 附件不在这张表里 —— 长按菜单另给了「上传 APK 附件 / 删除附件」，
   * 走的是 uploads.github.com 的二进制通道，是另一件事，混进来只会让
   * 一个「保存」按钮同时干两种慢操作。
   */
  function editRelease(repo, rel) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));

    var isDraft = !!rel.draft;
    /* 草稿和预发布都不参与 latest 判定（GitHub 也不允许），
       给它们显示这个勾只会让人白勾一次 */
    var canLatest = !isDraft && !rel.prerelease;
    var latestInit = false, latestBox = null;

    var body =
      '<div class="field"><label>' + window.I18n.t('标签版本') + ' <span style="color:var(--danger)">*</span></label>' +
      UI.input({ id: 'er-tag', mono: 1, value: rel.tag_name || '', autocomplete: 'off' }) +
      '<div class="hint">' + window.I18n.t("可以直接改成别的标签；填一个不存在的标签，会基于下面的目标分支现建一个。") + '</div>' +
      '<div id="er-tagsel"></div></div>' +
      '<div class="field"><label>' + window.I18n.t('目标分支') + '</label>' +
      UI.input({ id: 'er-branch', mono: 1, value: rel.target_commitish || repo.default_branch || 'main',
        autocomplete: 'off' }) +
      '<div class="hint">' + window.I18n.t("只在标签还不存在、需要新建标签时起作用。") + '</div></div>' +
      '<div class="field"><label>' + window.I18n.t('发布标题') + '</label>' +
      UI.input({ id: 'er-name', value: rel.name || '', placeholder: rel.tag_name || '' }) + '</div>' +
      '<div class="field"><label class="rowflex" style="justify-content:space-between">' +
      '<span>' + window.I18n.t('说明') + '</span>' +
      '<button class="btn sm" id="er-prev" type="button">' + window.I18n.t('预览') + '</button></label>' +
      '<textarea class="textarea mono" id="er-body" rows="10" placeholder="' + window.I18n.t('本次更新内容…支持 Markdown') + '">' + U.esc(rel.body || '') + '</textarea>' +
      '<div id="er-prevbox" class="md" style="display:none;border:1px solid var(--border-muted);border-radius:8px;padding:10px"></div></div>' +
      '<div class="field"><label>' + window.I18n.t('选项') + '</label>' +
      '<label class="rowflex" style="gap:8px;padding:8px 0"><input type="checkbox" id="er-pre" style="width:16px;height:16px"' + (rel.prerelease ? ' checked' : '') + '>' +
      window.I18n.t("<span>标记为预发布版本</span></label>") +
      (canLatest
        ? '<label class="rowflex" style="gap:8px;padding:8px 0"><input type="checkbox" id="er-latest" style="width:16px;height:16px" disabled>' +
          window.I18n.t("<span>设为最新版本（latest）</span></label>")
        : '') +
      (isDraft
        ? '<label class="rowflex" style="gap:8px;padding:8px 0"><input type="checkbox" id="er-draft" style="width:16px;height:16px" checked>' +
          window.I18n.t("<span>保持草稿（取消勾选＝立即发布）</span></label>")
        : '') +
      '</div>';

    UI.sheet({
      title: window.I18n.t('编辑发布详情'),
      icon: 'pencil',
      full: true,
      body: body,
      foot: UI.sheetFoot({ ok: window.I18n.t('保存') }),
      onMount: function () {
        var root = document.getElementById('sheet-root');
        var q = function (sel) { return root.querySelector(sel); };
        var tagEl = q('#er-tag'), branchEl = q('#er-branch'), nameEl = q('#er-name');
        var bodyTa = q('#er-body'), preEl = q('#er-pre'), draftEl = q('#er-draft');
        latestBox = q('#er-latest');

        /* 已有标签下拉：改标签最常见的是「发错了 tag，挪到正确的那条」，
           手打容易打错，能挑就让人挑。拉不到就不显示，不影响手填。 */
        window.API.get('/repos/' + repo.full_name + '/tags', { per_page: 100 }, { cache: 60000 })
          .then(function (r) {
            var tags = (r.data || []).map(function (t) { return t.name; });
            var holder = q('#er-tagsel');
            if (!holder || !tags.length) return;
            holder.innerHTML = '<select class="input mono" id="er-tagexist" style="margin-top:6px">' +
              '<option value="">' + window.I18n.t('或从已有标签中选择') + '</option>' +
              tags.map(function (t) { return '<option value="' + U.esc(t) + '">' + U.esc(t) + '</option>'; }).join('') +
              '</select>';
            q('#er-tagexist').onchange = function () { if (this.value) tagEl.value = this.value; };
          }).catch(function () { });

        /* 当前 latest 是谁：勾选框的初始状态要跟事实一致，
           否则「保存」会把别处刚设的最新版顶掉 */
        if (latestBox) {
          window.API.get('/repos/' + repo.full_name + '/releases/latest', null, { cache: 60000 })
            .then(function (r) { latestInit = !!(r && r.data && r.data.id === rel.id); })
            .catch(function () { latestInit = false; })
            .then(function () {
              var box = q('#er-latest');
              if (!box) return;
              box.disabled = false;
              box.checked = latestInit;
            });
        }

        /* 勾了预发布就不能再当 latest —— 与 GitHub 的规则保持一致，
           先禁用，别让人勾完再吃一个 422 */
        if (preEl && latestBox) {
          preEl.onchange = function () {
            if (preEl.checked) { latestBox.checked = false; latestBox.disabled = true; }
            else latestBox.disabled = false;
          };
        }

        var prevOn = false;
        var prevBtn = q('#er-prev');
        if (prevBtn) prevBtn.onclick = function () {
          var pv = q('#er-prevbox');
          prevOn = !prevOn;
          if (prevOn) {
            var html = '';
            try {
              html = (window.MD && window.MD.render)
                ? window.MD.render(bodyTa.value || '', { repo: repo.full_name, ref: (tagEl.value || rel.tag_name) })
                : U.esc(bodyTa.value || '');
            } catch (e) { html = U.esc(bodyTa.value || ''); }
            pv.innerHTML = html || '<span class="muted">' + window.I18n.t('（空）') + '</span>';
            pv.style.display = '';
            bodyTa.style.display = 'none';
            prevBtn.textContent = window.I18n.t('编辑');
          } else {
            pv.style.display = 'none';
            bodyTa.style.display = '';
            prevBtn.textContent = window.I18n.t('预览');
          }
        };

        q('[data-no]').onclick = function () { UI.closeSheet(); };

        q('[data-yes]').onclick = function () {
          var tag = (tagEl.value || '').trim();
          if (!tag) return UI.toast(window.I18n.t("请填写标签版本"));
          var pre = !!(preEl && preEl.checked);
          var draft = isDraft && draftEl ? !!draftEl.checked : false;

          /* 表单语义是「保存我看到的样子」：看得见的字段显式送一遍。
             draft 只在原本就是草稿时才送 —— 已发布的版本不送这个字段，
             免得把「发布」翻回「草稿」。 */
          var patch = {
            tag_name: tag,
            target_commitish: (branchEl.value || '').trim() || repo.default_branch || 'main',
            name: (nameEl.value || '').trim() || tag,
            body: bodyTa.value || '',
            prerelease: pre
          };
          if (isDraft) patch.draft = draft;
          /* make_latest 只在用户真的动过这个勾时才送：
             随手送 'false' 会把别处刚设的最新版打掉 */
          if (latestBox && !latestBox.disabled && !pre && (!isDraft || !draft) &&
              latestBox.checked !== latestInit) {
            patch.make_latest = latestBox.checked ? 'true' : 'false';
          }

          UI.loading(true);
          window.API.patch('/repos/' + repo.full_name + '/releases/' + rel.id, patch)
            .then(function (r) {
              UI.loading(false);
              var d = (r && r.data) || {};
              /* 先就地改本地对象，整页重绘前界面就是对的 */
              rel.tag_name = d.tag_name || tag;
              rel.name = d.name || '';
              rel.body = d.body !== undefined ? d.body : patch.body;
              rel.prerelease = !!d.prerelease;
              rel.draft = !!d.draft;
              rel.target_commitish = d.target_commitish || patch.target_commitish;
              if (d.published_at) rel.published_at = d.published_at;
              UI.closeSheet();
              UI.toast(rel.draft ? window.I18n.t("已保存为草稿") : window.I18n.t("发布详情已更新"));
              /* releases 列表、latest、tags 三处都吃缓存，全清掉再重画 */
              try { window.API.clearCache('/repos/' + repo.full_name + '/releases'); } catch (e) { }
              try { window.API.clearCache('/repos/' + repo.full_name + '/tags'); } catch (e) { }
              try { window.App.invalidate('/' + repo.full_name); } catch (e) { }
              window.Router.reload();
            })
            .catch(function (e) {
              UI.loading(false);
              UI.toast(window.I18n.t('保存失败：') + (e.status === 422
                ? window.I18n.t("标签已被占用或字段无效")
                : (e.status === 404 || e.status === 403)
                  ? window.I18n.t("需要仓库写权限")
                  : (e.message || e)));
            });
        };
      }
    });
  }

  /** 删除发布的某个附件：列出所有附件供选择 → 确认 → DELETE asset。
   *  误删了附件不影响发布本身，重新上传即可，所以不需要二次确认之外的保护。 */
  function delAssetRel(repo, rel, el) {
    if (!rel.assets || !rel.assets.length) return UI.toast(window.I18n.t("该发布暂无附件"));
    var items = rel.assets.map(function (a) {
      return { icon: 'package', label: a.name + '（' + U.bytes(a.size) + '）', key: String(a.id) };
    });
    UI.menu(window.I18n.t('删除附件'), items).then(function (id) {
      if (!id) return;
      var asset = rel.assets.filter(function (a) { return String(a.id) === id; })[0];
      if (!asset) return;
      UI.confirm(window.I18n.t('删除附件'),
        window.I18n.t("将从 ") + rel.tag_name + window.I18n.t(" 中删除附件「") + asset.name + '」。' +
        window.I18n.t("发布本身不会被删除，附件删除后可重新上传。"),
        window.I18n.t('删除'), true).then(function (ok) {
          if (!ok) return;
          UI.loading(true);
          window.API.del('/repos/' + repo.full_name + '/releases/assets/' + asset.id)
            .then(function () {
              UI.loading(false);
              UI.toast(window.I18n.t("已删除附件 ") + asset.name);
              /* 从本地列表里移除这个附件，不用整页刷新 */
              rel.assets = rel.assets.filter(function (a) { return a.id !== asset.id; });
              window.Router.reload();
            })
            .catch(function (e) {
              UI.loading(false);
              UI.toast(window.I18n.t('删除失败：') + (e.message || e));
            });
        });
    });
  }

  /** 给某条发布补传附件（漏传的 APK 就靠这个）：选文件 → 同名旧附件先删 → 原生直传。
   *  与「创建发布」的附件上传走同一条原生二进制通道，复用同款 200MB 上限。 */
  function upApkRel(repo, rel) {
    if (!window.Native.canPick()) {
      return UI.confirm(window.I18n.t('需要应用内支持'), window.I18n.t("当前环境无法选择本地文件。请安装最新版应用后重试。"), window.I18n.t('知道了')).then(function () {});
    }
    window.Native.pickFile('*/*').then(function (meta) {
      if (!meta) return;
      if (meta.size > 200 * 1024 * 1024) return UI.toast(window.I18n.t("文件过大，单个附件不超过 200MB"));
      var olds = (rel.assets || []).filter(function (a) { return a.name === meta.name; });
      UI.confirm(window.I18n.t("上传附件到 ") + rel.tag_name,
        window.I18n.t("将上传「") + meta.name + '」（' + U.bytes(meta.size) + '）' +
        (olds.length ? window.I18n.t("，并替换同名旧附件（") + U.bytes(olds[0].size) + '）' : window.I18n.t("，支持 APK / AAB / ZIP 等任意文件")) + '。',
        window.I18n.t("上传")).then(function (go) {
          if (!go) return;
          UI.loading(true);
          /* GitHub 不允许同名附件并存 —— 传之前把同名的旧附件删掉，失败才算失败 */
          var pre = Promise.resolve();
          olds.forEach(function (a) {
            pre = pre.then(function () {
              return window.API.del('/repos/' + repo.full_name + '/releases/assets/' + a.id);
            });
          });
          pre.then(function () {
            var url = 'https://uploads.github.com/repos/' + repo.full_name +
              '/releases/' + rel.id + '/assets?name=' + encodeURIComponent(meta.name) +
              '&label=' + encodeURIComponent(meta.name);
            return window.Native.uploadBinary(url, meta.uri, {
              'Authorization': 'Bearer ' + window.Session.token,
              'Accept': 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28',
              'Content-Type': meta.mime || 'application/octet-stream'
            }).then(function (res) {
              /* 原生回执是 {status, body}：status=0 是本地异常（内存/网络），
                 >=400 是 GitHub 拒绝 —— 都要转成失败，不然这里会把
                 「上传失败」当成「上传完成」报喜。 */
              if (res && (res.status === 0 || res.status >= 400)) {
                var m = '';
                try { m = (JSON.parse(res.body) || {}).error
                      || (JSON.parse(res.body) || {}).message || ''; } catch (e) {
  }
                throw new Error(m || ('HTTP ' + res.status));
              }
              return res;
            });
          }).then(function () {
            UI.loading(false);
            UI.toast(window.I18n.t("附件已上传到 ") + rel.tag_name);
            try { window.App.invalidate('/repos/' + repo.full_name + '/releases'); } catch (e) {
  }
            window.Router.reload();
          }).catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t('上传失败：') + (e.status === 422 ? window.I18n.t("同名附件冲突或无权限") : e.message));
          });
        });
    }).catch(function (e) {
      if (e.message !== window.I18n.t('选择文件超时')) UI.toast(window.I18n.t("选择失败：") + e.message);
    });
  }

  /** 删除发布： danger 确认 → DELETE → 行从列表里消失（删光了自动重画空态） */
  function delRelease(repo, rel, el) {
    var n = rel.assets ? rel.assets.length : 0;
    UI.confirm(window.I18n.t("删除发布 ") + rel.tag_name,
      window.I18n.t("将删除发布「") + (rel.name || rel.tag_name) + '」' +
      (n ? window.I18n.t("及其 ") + n + window.I18n.t(" 个附件") : '') +
      window.I18n.t("。git 标签会保留，但这个版本会从 Release 列表里消失，操作不可撤销。"),
      window.I18n.t('删除'), true).then(function (ok) {
        if (!ok) return;
        UI.loading(true);
        window.API.del('/repos/' + repo.full_name + '/releases/' + rel.id)
          .then(function () {
            UI.loading(false);
            UI.toast(window.I18n.t('已删除 ') + rel.tag_name);
            /* 列表里删掉这一行就够；这个 .list 空了才整页重画（画空态）。
               详情页没有行可摘（el 为 null）—— 删完得离开，留在原地会继续
               显示一个已经不存在的版本 */
            if (el && el.parentNode) {
              var list = el.parentNode;
              list.removeChild(el);
              if (!UI.$$('.list-row', list).length) window.Router.reload();
            } else {
              window.Router.go('/' + repo.full_name + '/releases');
            }
          })
          .catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t('删除失败：') + (e.status === 403 ? window.I18n.t('需要仓库写权限') : e.message));
          });
      });
  }

  /* 发布详情页（page-detail.js）要挂同一份菜单：入口在那边顶栏，内容不另写一份 */
  window.ReleaseMenu = {
    open: function (repo, rel) { return relMenu(repo, rel, null); }
  };

  /* ============ 发布 ============ */
  function tabReleases(repo, ctx, box) {
    var canRelease = canPush(repo);

    box.innerHTML =
      (canRelease ? '<div style="padding:10px 12px">' +
        '<button class="btn primary block" id="newrel">' + window.icon('tag', 15) + ' ' + window.I18n.t('创建新的发布版本') + '</button></div>' : '') +
      '<div id="rlist">' + UI.skeleton(4) + '</div>';

    var nb = UI.$('#newrel', box);
    if (nb) nb.onclick = function () { newRelease(repo); };

    /** 长按发布条目 → 菜单（删除藏在菜单里，避免手滑点错）。
     *  与通知/收藏夹同款手势：点一下照常进详情，长按 550ms 出菜单 ——
     *  比 500 稍长一点，快滚列表不容易误弹。 */
    function bindRelLongPress(list) {
      UI.$$('.list .list-row', b2root()).forEach(function (el) {
        var rel = list[Number(el.getAttribute('data-i'))];
        if (!rel) return;
        var wasLong = UI.bindLongPress(el, function () { relMenu(repo, rel, el); }, 550);
        /* 长按松手会带出一次合成 click —— 在这里吞掉，
           不然全局 data-go 委托会把「菜单背后的页面」跳走 */
        el.addEventListener('click', function (e) {
          if (wasLong()) { e.stopPropagation(); e.preventDefault(); }
        });
      });
      function b2root() { return UI.$('#rlist', box) || box; }
    }

    return window.API.get('/repos/' + repo.full_name + '/releases', { per_page: 50 }, { cache: 60000 }).then(function (r) {
      var list = r.data || [];
      var b = UI.$('#rlist', box); if (!b) return;
      if (!list.length) {
        b.innerHTML = UI.empty('tag', window.I18n.t("暂无发布版本"),
          canRelease ? window.I18n.t("点上方按钮发布第一个版本，可附加 APK 等文件；发布后长按条目可删除") : window.I18n.t("维护者发布版本后会显示在这里"));
        return;
      }
      b.innerHTML = '<div class="list">' + list.map(function (rel, i) {
        var assets = rel.assets || [];
        return '<button class="list-row" data-go="/' + U.esc(repo.full_name) + '/releases/' + U.esc(rel.tag_name) + '" data-i="' + i + '">' +
          '<span style="color:' + (rel.prerelease ? 'var(--attention)' : 'var(--success)') + ';margin-top:3px">' + window.icon('tag', 16) + '</span>' +
          '<span class="row-main"><span class="row-title">' + U.esc(rel.name || rel.tag_name) +
          (rel.draft ? ' <span class="chip" style="padding:0 5px">' + window.I18n.t('草稿') + '</span>' : '') + '</span>' +
          '<span class="row-desc mono">' + U.esc(rel.tag_name) + (rel.prerelease ? ' · ' + window.I18n.t('预览版') : '') + '</span>' +
          '<span class="row-meta"><span>' + U.esc((rel.author && rel.author.login) || '') + '</span><span>' + U.date(rel.published_at) + '</span>' +
          (assets.length ? '<span>' + window.icon('package', 12) + assets.length + window.I18n.t(" 个附件 · ") +
            U.num(assets.reduce(function (s, a) { return s + (a.download_count || 0); }, 0)) + window.I18n.t(" 次下载</span>") : '') +
          '</span></span></button>';
      }).join('') + '</div>';
      window.bindRepoCards(b);
      bindRelLongPress(list);
    }).catch(function (e) { UI.$('#rlist', box).innerHTML = UI.errorBox(e); });
  }

  /* ============ 创建 Release（可上传 APK 等附件） ============ */
  function newRelease(repo) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));

    var files = [];      // [{name,size,mime,uri}]
    var MAX_ASSET = 200 * 1024 * 1024;

    var body =
      window.I18n.t('<div class="field"><label>标签版本 <span style="color:var(--danger)">*</span></label>') +
      UI.input({ id: 'rl-tag', mono: 1, placeholder: 'v1.0.0', autocomplete: 'off' }) +
      window.I18n.t('<div class="hint">如果标签不存在，会自动基于目标分支创建。</div></div>') +
      window.I18n.t('<div class="field"><label>目标分支</label>') +
      UI.input({ id: 'rl-branch', mono: 1, value: repo.default_branch || 'main', autocomplete: 'off' }) + '</div>' +
      window.I18n.t('<div class="field"><label>发布标题</label>') +
      UI.input({ id: 'rl-name', placeholder: window.I18n.t("留空则使用标签名") }) + '</div>' +
      window.I18n.t('<div class="field"><label>说明</label>') +
      '<textarea class="textarea" id="rl-body" rows="5" placeholder="' + window.I18n.t("本次更新内容…") + '"></textarea></div>' +
      window.I18n.t('<div class="field"><label>附加文件（APK 等）</label>') +
      '<div class="upload-box">' +
      '<button class="btn block" id="rl-pick">' + window.icon('upload', 15) + window.I18n.t(' 选择文件</button>') +
      '<div id="rl-files" class="upload-list"></div>' +
      window.I18n.t('<div class="hint">支持 APK / AAB / ZIP 等任意文件，单个不超过 200MB。</div>') +
      '</div></div>' +
      window.I18n.t('<div class="field"><label>选项</label>') +
      '<label class="rowflex" style="gap:8px;padding:8px 0"><input type="checkbox" id="rl-pre" style="width:16px;height:16px">' +
      window.I18n.t("<span>标记为预发布版本</span></label>") +
      '<label class="rowflex" style="gap:8px;padding:8px 0"><input type="checkbox" id="rl-draft" style="width:16px;height:16px">' +
      window.I18n.t("<span>保存为草稿（暂不公开）</span></label>") +
      '</div>';

    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: window.I18n.t("创建发布版本"), full: true, body: body,
      foot: UI.sheetFoot({ ok: window.I18n.t('发布') }),
      onMount: function () {
        var pick = root.querySelector('#rl-pick');
        var listEl = root.querySelector('#rl-files');

        function paintFiles() {
          if (!files.length) { listEl.innerHTML = ''; return; }
          listEl.innerHTML = files.map(function (f, i) {
            return '<div class="upload-item">' +
              '<span class="fi">' + window.icon(isApk(f.name) ? 'package' : 'file', 18) + '</span>' +
              '<span class="grow"><span class="fn">' + U.esc(f.name) + '</span>' +
              '<span class="fs">' + U.bytes(f.size) + ' · ' + U.esc(f.mime) + '</span></span>' +
              '<button class="icon-btn" data-rm="' + i + '" aria-label="' + U.esc(window.I18n.t('移除')) + '">' + window.icon('x', 16) + '</button></div>';
          }).join('');
          UI.$$('[data-rm]', listEl).forEach(function (b) {
            b.onclick = function () {
              files.splice(parseInt(b.getAttribute('data-rm'), 10), 1);
              paintFiles();
            };
          });
        }

        pick.onclick = function () {
          if (!window.Native.canPick()) {
            return UI.confirm(window.I18n.t('需要应用内支持'),
              window.I18n.t("当前环境无法选择本地文件。请安装最新版应用后重试。"), window.I18n.t('知道了')).then(function () {});
          }
          window.Native.pickFile('*/*').then(function (meta) {
            if (!meta) return;
            if (meta.size > MAX_ASSET) return UI.toast(window.I18n.t("文件过大，单个附件不超过 200MB"));
            files.push(meta);
            paintFiles();
          }).catch(function (e) {
            if (e.message !== window.I18n.t('选择文件超时')) UI.toast(window.I18n.t("选择失败：") + e.message);
          });
        };

        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        root.querySelector('[data-yes]').onclick = function () {
          var tag = root.querySelector('#rl-tag').value.trim();
          if (!tag) return UI.toast(window.I18n.t("请填写标签版本"));
          var isPre = root.querySelector('#rl-pre').checked;
          var isDraft = root.querySelector('#rl-draft').checked;

          UI.loading(true);
          window.API.post('/repos/' + repo.full_name + '/releases', {
            tag_name: tag,
            target_commitish: root.querySelector('#rl-branch').value.trim() || repo.default_branch,
            name: root.querySelector('#rl-name').value.trim() || tag,
            body: root.querySelector('#rl-body').value || '',
            draft: isDraft,
            prerelease: isPre
          }).then(function (r) {
            var rel = r.data;
            if (!files.length) { UI.loading(false); return rel; }
            /* 并发上传附件（二进制走原生）。
               原来逐个排队，附件一多（比如一次发 5 个 APK + 校验文件）
               耗时就是好几轮往返叠加。附件之间互不依赖，并发是安全的。 */
            return mapLimit(files, UPLOAD_CONCURRENCY, function (f) {
              var url = 'https://uploads.github.com/repos/' + repo.full_name +
                '/releases/' + rel.id + '/assets?name=' + encodeURIComponent(f.name) +
                '&label=' + encodeURIComponent(f.name);
              return window.Native.uploadBinary(url, f.uri, {
                'Authorization': 'Bearer ' + window.Session.token,
                'Accept': 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28',
                'Content-Type': f.mime || 'application/octet-stream'
              }).then(function (res) {
                // status=0 本地异常 / >=400 GitHub 拒绝：转失败，别报喜
                if (res && (res.status === 0 || res.status >= 400)) {
                  var m = '';
                  try { m = (JSON.parse(res.body) || {}).error
                        || (JSON.parse(res.body) || {}).message || ''; } catch (e) {
    }
                  throw new Error(m || ('HTTP ' + res.status));
                }
                return res;
              });
            }).then(function (r) {
              /* 附件没传全也要说清楚：Release 已经建好了，
                 别让用户以为全部成功 */
              if (r.failed.length) {
                var fm = r.failed[0].error;
                throw new Error(r.failed.length + window.I18n.t(" 个附件上传失败：") +
                  (fm && fm.message ? fm.message : window.I18n.t('未知错误')));
              }
              return rel;
            });
          }).then(function (rel) {
            UI.loading(false);
            UI.closeSheet();
            UI.toast(files.length ? window.I18n.t("已发布，附件上传完成") : window.I18n.t("发布成功"));
            try { window.App.invalidate('/repos/' + repo.full_name + '/releases'); } catch (e) {
    }
            window.Router.go('/' + repo.full_name + '/releases/' + encodeURIComponent(rel.tag_name));
          }).catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t('发布失败：') + (e.status === 422 ? window.I18n.t("标签已存在或无权限") : e.message));
          });
        };
      }
    });
  }

  function isApk(name) { return /\.apk$/i.test(name || ''); }
  window.newRelease = newRelease;

  /* ============================================================
   * 在线编辑 / 新建文件（对标官网的铅笔图标与 Add file → Create new file）
   *
   * GitHub 的 contents 接口只用一个 PUT 就能写完，靠「带不带 sha」区分
   * 新建与更新：带 sha 是更新已有文件，不带就是新建。所以编辑器可以做成
   * 同一套界面，只是预填的来源不同。
   * ============================================================ */

  /**
   * 提交文件内容要的 Base64（UTF-8 安全）。
   *
   * 不能直接 `btoa(str)` —— 它只认 Latin-1，正文里一个中文或 emoji 就抛
   * InvalidCharacterError；而提交是在 onclick 里同步算的，异常一抛，按钮就
   * 「点了没反应」（不弹 toast、不发请求、也不报错）。所以必须先把字符串按
   * UTF-8 拆成字节再逐字节编码。
   *
   * 这个方法原先是跟着「一键打包 APK」向导那块代码待在一起的（向导也用它拼
   * 工作流内容），v1.2.86 整块删掉时被一起带走了，导致改文件后点「提交更改」
   * 静默失败。现在挪回文件编辑这边，它本来就是文件提交的基础件。
   */
  function b64(str) {
    var s = String(str == null ? '' : str);
    var bin = '';
    if (window.TextEncoder) {
      var bytes = new TextEncoder().encode(s);
      for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    } else {
      /* 老 WebView 兜底：同样是先转成 UTF-8 字节串 */
      bin = unescape(encodeURIComponent(s));
    }
    return btoa(bin);
  }

  /**
   * 读某个分支上某文件的文本 + sha。
   * 返回 null 有三种情况：文件不存在、这是个目录、文件超过 1MB（接口不吐 content）。
   * 前两种对「新建」来说完全正常，所以这里不抛错，交给调用方判断。
   */
  function readFileText(repo, ref, path) {
    return window.API.get('/repos/' + repo.full_name + '/contents/' + encodePath(path), { ref: ref }, { cache: 0 })
      .then(function (r) {
        var d = r && r.data;
        if (!d || Array.isArray(d) || !d.content) return null;
        return { text: U.decodeBase64(d.content), sha: d.sha };
      })
      .catch(function (e) {
        if (e && (e.status === 404 || e.status === 422)) return null;
        throw e;
      });
  }

  /** 拉分支名做下拉；失败时至少保证当前 ref 可选，不给空的下拉 */
  function loadBranchNames(repo, cur) {
    return window.API.get('/repos/' + repo.full_name + '/branches', { per_page: 100 }, { cache: 30000 })
      .then(function (r) {
        var bs = (r.data || []).map(function (x) { return x.name; });
        if (cur && bs.indexOf(cur) < 0) bs.unshift(cur);
        return bs.length ? bs : [cur || repo.default_branch];
      })
      .catch(function () { return [cur || repo.default_branch]; });
  }

  function branchSelectHtml(id, branches, cur) {
    return '<select class="input mono" id="' + id + '">' + branches.map(function (b) {
      return '<option value="' + U.esc(b) + '"' + (b === cur ? ' selected' : '') + '>' + U.esc(b) + '</option>';
    }).join('') + '</select>';
  }

  /**
   * 编辑器本体。opt.isNew = 新建（路径可改、不带 sha）；否则是编辑已有文件。
   * 预填数据由调用方准备好传进来，编辑器自己不发「读」请求，
   * 这样加载态和错误提示都在入口处统一处理。
   */
  function openEditor(repo, ref, opt) {
    opt = opt || {};
    var isNew = !!opt.isNew;
    var path = opt.path || '';
    var sha = opt.sha || null;
    var text = opt.text || '';
    var branches = opt.branches || [ref || repo.default_branch];
    var name = path.split('/').pop();
    var root = document.getElementById('sheet-root');

    var body =
      window.I18n.t('<div class="field"><label>文件路径') + (isNew ? ' <span style="color:var(--danger)">*</span>' : '') + '</label>' +
      (isNew
        ? UI.input({ id: 'ef-path', mono: 1, value: path, placeholder: window.I18n.t('例如 docs/guide.md'),
              attrs: 'spellcheck="false"' })
        : UI.input({ id: 'ef-path', mono: 1, value: path, attrs: 'readonly' }) +
          window.I18n.t('<div class="hint">要改文件名请用/web 端的重命名，或直接新建到新路径。</div>')) +
      '</div>' +
      window.I18n.t('<div class="field"><label>提交到分支</label>') + branchSelectHtml('ef-branch', branches, ref) +
      '<div class="hint">' + (isNew
        ? window.I18n.t("这个分支上还不存在该文件，提交后会新建它。")
        : window.I18n.t("换成本仓库其他分支就能把改动提交过去；当前分支以外的分支需要有写权限。")) + '</div></div>' +
      window.I18n.t('<div class="field"><label>文件内容') + (isNew ? '' : ' <span class="muted" style="font-weight:400">（' +
        U.esc(U.bytes(text.length)) + '）</span>') + '</label>' +
      '<div class="rowflex" style="justify-content:flex-end;margin-bottom:6px"><button class="btn sm" id="ef-wrap"></button></div>' +
      '<div class="editor' + (isCodeWrap() ? ' wrap' : '') + '" id="ef-ed" style="font-size:var(--code-font, 13px)">' +
        '<div class="ed-hl" aria-hidden="true"><div class="ed-inner" id="ef-hl"></div></div>' +
        '<textarea class="ed-ta" id="ef-body" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off"></textarea>' +
      '</div>' +
      '<div class="hint" id="ef-stat"></div></div>' +
      window.I18n.t('<div class="field"><label>提交信息 <span style="color:var(--danger)">*</span></label>') +
      UI.input({ id: 'ef-msg', placeholder: isNew ? 'Create ' + name : 'Update ' + name }) + '</div>' +
      window.I18n.t('<div class="muted tiny">提交后会立即写入该分支。若改动涉及多个文件，建议在网页端一起处理。</div>');

    UI.sheet({
      title: isNew ? window.I18n.t("新建文件") : window.I18n.t('编辑 ') + U.esc(name),
      full: true, body: body,
      foot: UI.sheetFoot({ ok: isNew ? window.I18n.t("创建文件") : window.I18n.t("提交更改") }),
      onMount: function () {
        var ta = root.querySelector('#ef-body');
        var stat = root.querySelector('#ef-stat');
        var hl = root.querySelector('#ef-hl');
        var edEl = root.querySelector('#ef-ed');
        var wbtn = root.querySelector('#ef-wrap');

        /* 高亮层跟着 textarea 一起滚：textarea 是唯一的滚动条，
           高亮层用 transform 平移对齐它。换行态下不横向滚。 */
        function syncScroll() {
          hl.style.transform = 'translate(' + (-ta.scrollLeft) + 'px,' + (-ta.scrollTop) + 'px)';
        }
        function renderHl() {
          hl.innerHTML = codeRowsHtml(highlightLines(ta.value, name));
          syncScroll();
        }
        function updStat() {
          var v = ta.value;
          var lines = v.split('\n').length;
          stat.textContent = lines + window.I18n.t(" 行 · ") + U.bytes(v.length) +
            (opt.text !== undefined && v === opt.text ? window.I18n.t(" · 未修改") : '');
        }
        function paintWrap() {
          var on = isCodeWrap();
          edEl.classList.toggle('wrap', on);
          ta.setAttribute('wrap', on ? 'soft' : 'off');
          wbtn.innerHTML = window.icon('three-bars', 13) + ' ' + (on ? window.I18n.t('不换行') : window.I18n.t('自动换行'));
        }

        ta.value = text;
        paintWrap();
        renderHl();
        updStat();

        var hlTimer = null;
        ta.oninput = function () {
          updStat();
          if (hlTimer) clearTimeout(hlTimer);
          hlTimer = setTimeout(renderHl, 150);
        };
        ta.onscroll = syncScroll;
        wbtn.onclick = function () {
          setCodeWrap(!isCodeWrap());
          paintWrap();
          renderHl();
        };

        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        root.querySelector('[data-yes]').onclick = function () {
          var p = root.querySelector('#ef-path').value.trim().replace(/^\/+|\/+$/g, '');
          if (!p) return UI.toast(window.I18n.t("请填写文件路径"));
          var msg = root.querySelector('#ef-msg').value.trim() || (isNew ? 'Create ' + p : 'Update ' + p);
          var branch = root.querySelector('#ef-branch').value || repo.default_branch;
          var content = ta.value;
          if (!isNew && content === text) return UI.toast(window.I18n.t('内容没有变化'));

          UI.loading(true);
          var payload = { message: msg, content: b64(content), branch: branch };
          /* 不换分支就用现成的 sha；换了分支必须在目标分支重取，
             因为同一个路径在不同分支上指向的 blob 可能不同。 */
          var getSha = !isNew && branch === ref
            ? Promise.resolve(sha)
            : readFileText(repo, branch, p).then(function (r) { return r ? r.sha : null; });

          getSha.then(function (s) {
            if (s) payload.sha = s;
            return window.API.put('/repos/' + repo.full_name + '/contents/' + encodePath(p), payload);
          }).then(function () {
            UI.loading(false);
            UI.closeSheet();
            UI.toast(isNew ? window.I18n.t("文件已创建") : window.I18n.t("已提交更改"));
            try { window.App.cacheDel('repo_' + repo.full_name); } catch (e) {
    }
            window.Router.go(refUrl(repo, 'blob', p, branch));
            window.Router.reload();
          }).catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t('提交失败：') + (e.status === 422 ? window.I18n.t("无写入权限或内容与分支不匹配") : e.message));
          });
        };
      }
    });
  }

  /** 编辑已有文件：从文件页的「编辑」进入 */
  function editFile(repo, ref, path) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    if (!canPush(repo)) return UI.toast(window.I18n.t('没有该仓库的写入权限'));
    UI.loading(true);
    Promise.all([readFileText(repo, ref, path), loadBranchNames(repo, ref)])
      .then(function (rs) {
        UI.loading(false);
        var f = rs[0];
        if (!f) {
          return UI.confirm(window.I18n.t("无法在线编辑"),
            window.I18n.t("这个文件太大（超过 1MB）、是二进制格式，或者在 ") + ref + window.I18n.t(' 上不存在。\n\n可以新建一个同名文件覆盖它，二进制文件建议在网页端处理。'),
            window.I18n.t("仍然新建"), true).then(function (ok) {
            if (!ok) return;
            openEditor(repo, ref, { isNew: true, path: path, branches: rs[1] });
          });
        }
        openEditor(repo, ref, { isNew: false, path: path, text: f.text, sha: f.sha, branches: rs[1] });
      })
      .catch(function (e) {
        UI.loading(false);
        UI.toast(window.I18n.t("读取文件失败：") + e.message);
      });
  }

  /* ============================================================
   * 完整编辑界面：点「编辑」才进（能改分支、提交信息）
   *
   * 以前 editFile() 会开一层整屏 sheet（路径 / 分支 / 提交信息 / 代码全挤在
   * 一起）。这里把同一套提交能力搬到 #fbody 里，保存后仍停在这个文件上。
   * 只改一行字的用户走 startQuickEdit()（双击就地改），不必进这个界面。
   *
   * 提交链路与 openEditor 完全一致：PUT /repos/.../contents/...，
   * 带 sha 是更新、不带是新建；换分支时必须在目标分支重取 sha。
   * ============================================================ */
  /* ============================================================
   * 就地编辑（双击代码区）：界面不换，代码区原地变输入框
   *
   * 和第二个软件一样：代码还是那一屏代码，只是变成可输入，光标落在双击的
   * 那一行，键盘直接弹出来。没有分支下拉、没有提交信息、不跳任何表单。
   * 分支 / 提交信息这类「其他信息」只在点「编辑」进完整界面时改。
   *
   * 做法：保留 .code-view 外壳和 .code-tools，只把里面的 .code-lines
   * 换成一个同字体同背景的 textarea；工具条上临时加「取消 / 提交更改」。
   * 取消时把原来的 .code-lines 节点放回，零请求、瞬间回到查看态。
   * ============================================================ */
  /** 就地改字。返回 true 表示「已经接管」（开编了，或已经给过提示）；
      false 表示这里没有可编辑的正文，调用方可以退回整页编辑。 */
  function startQuickEdit(repo, ref, path, box, e, getRaw) {
    if (!window.Session.isLogin) { UI.toast(window.I18n.t('请先登录')); return true; }
    if (!canPush(repo)) { UI.toast(window.I18n.t('没有该仓库的写入权限')); return true; }
    var host = UI.$('#fbody', box);
    if (!host) return false;
    if (e && e.preventDefault) e.preventDefault();
    try { window.getSelection().removeAllRanges(); } catch (err) {
    }

    /* Markdown 渲染态里，正文里每个代码块也是 .code-lines（带行号），
       但那只是文件里的一小段。要是在那儿接管，整份文件会被塞进那个代码块的位置：
       看到的还是周围的排版，光标却按整份文件算行 —— 点哪儿都对不上。
       所以渲染态一律当成「没有代码行」，先切「源码」再进编辑。 */
    /* data-md-back：这一次的「源码」是我们替他切的 —— 切完 #mdv 就没了，
       重入时靠它记住「取消要退回渲染稿」 */
    var mdView = !!UI.$('#mdv', host);
    /* 这一次的「源码」是我们替他切的：切完 #mdv 就没了，重入时靠它记住
       「取消要退回渲染稿」。注意它只影响取消，不影响下面找代码行 ——
       源码态里那枚「源码」按钮已经没接回调，再点只会原地打转。 */
    var inMdRender = mdView || host.getAttribute('data-md-back') === '1';
    var linesEl = mdView ? null : UI.$('.code-lines', host);
    if (!linesEl) {
      var srcBtn = mdView ? UI.$('button[data-mdv="code"]', host) : null;
      if (!srcBtn) return false;
      host.setAttribute('data-md-back', '1');
      srcBtn.click();
      setTimeout(function () { startQuickEdit(repo, ref, path, box, null, getRaw); }, 0);
      return true;
    }

    var name = path.split('/').pop();
    var rows = UI.$$('.crow', linesEl);
    var text = (getRaw && getRaw()) || rows.map(function (r) {
      var c = r.querySelector('.lc');
      return c ? c.textContent : '';
    }).join('\n');

    /* 光标落在双击的那一行开头 */
    var at = 0;
    var hit = e && e.target && e.target.closest ? e.target.closest('.crow') : null;
    if (hit) {
      var idx = rows.indexOf(hit);
      for (var i = 0; i < idx && i < rows.length; i++) {
        var c2 = rows[i].querySelector('.lc');
        at += (c2 ? c2.textContent : '').length + 1;
      }
    }

    var size = window.Store.get('codeFont') || 13;
    var wrap = isCodeWrap();
    var ta = document.createElement('textarea');
    ta.className = 'ed-ta quick-edit-ta';
    ta.setAttribute('spellcheck', 'false');
    ta.setAttribute('autocomplete', 'off');
    ta.setAttribute('autocapitalize', 'off');
    ta.setAttribute('autocorrect', 'off');
    ta.setAttribute('wrap', wrap ? 'soft' : 'off');
    /* 高度不设上限：以前 min-height:60vh + max-height:70vh 正好把一页占满，
       页面高度=视口高度，于是 #view 根本滚不动 —— 顶上那几排（标题 / Star 那行 /
       页签）永远滑不上去，编辑区只剩半屏。现在让 textarea 跟着内容长，滚动交给
       #view 一个容器；min-height:100vh 保证短文件也能把上面几排顶出屏幕。
       data-grow 是给 app.js 的键盘感知看的：比可视区还高的控件不参与
       「整块滚进视口」，否则滚到头也露不全，只会把光标甩出去。 */
    ta.style.cssText =
      'display:block;width:100%;box-sizing:border-box;min-height:100vh;' +
      'font-family:var(--mono);font-size:var(--code-font, ' + size + 'px);line-height:1.6;' +
      'padding:10px 12px 10px 4em;resize:none;overflow-y:hidden;' +
      'white-space:' + (wrap ? 'pre-wrap' : 'pre') + ';' +
      'word-break:' + (wrap ? 'break-word' : 'normal') + ';' +
      'overflow-x:' + (wrap ? 'hidden' : 'auto') + ';';
    ta.setAttribute('data-grow', '1');
    ta.value = text;

    /* 行号在这时候也不能没：就地编辑直接复用「编辑」页那套 .editor 配方 ——
       底下是高亮层（行号就是那层的 .ln），上面是透明字的 textarea。两层字体 /
       行高 / 内边距一致，折行规则也一致，所以行号和正文永远对得上；
       而 .editor.quick 把高度上限和内滚都去掉（见 app.css），滚动仍交给 #view。 */
    var ed = document.createElement('div');
    ed.className = 'editor quick' + (wrap ? ' wrap' : '');
    ed.style.fontSize = 'var(--code-font, ' + size + 'px)';
    ed.innerHTML = '<div class="ed-hl" aria-hidden="true"><div class="ed-inner"></div></div>';
    var hl = UI.$('.ed-inner', ed);
    ed.appendChild(ta);

    /* 不换行时正文可以横向滚，高亮层得跟着走，否则行号会跟字错位 */
    function syncScrollX() {
      hl.style.transform = 'translate(' + (-ta.scrollLeft) + 'px,0)';
    }
    ta.addEventListener('scroll', syncScrollX);
    function paintHl() {
      hl.innerHTML = codeRowsHtml(highlightLines(ta.value, name));
      syncScrollX();
    }

    host.setAttribute('data-quick', '1');
    /* 编辑态：底部应用导航让位（见 app.css 里 html[data-editing] 那两条） */
    document.documentElement.setAttribute('data-editing', '1');
    linesEl.parentNode.replaceChild(ed, linesEl);
    paintHl();

    var fit = UI.fitTextarea(ta);
    /* 连打时一帧一次就够，不必每个字符都让 8 万像素高的盒子重新排版 */
    var fitRaf = 0;
    ta.addEventListener('input', function () {
      if (fitRaf) return;
      fitRaf = requestAnimationFrame(function () { fitRaf = 0; paintHl(); fit(); });
    });

    var tools = UI.$('.code-tools', host);
    if (!tools) {
      tools = document.createElement('div');
      tools.className = 'code-tools';
      host.insertBefore(tools, host.firstChild);
    }
    var cancel = document.createElement('button');
    cancel.className = 'btn sm';
    cancel.textContent = window.I18n.t('取消');
    var save = document.createElement('button');
    save.className = 'btn sm primary';
    /* 就地编辑只负责改字：真正要提交信息、换分支、看差异的是「编辑」那一页，
       两处各写一遍提交逻辑迟早不一致（一处补了 sha、另一处忘了）。 */
    save.textContent = window.I18n.t('下一步');
    tools.appendChild(cancel);
    tools.appendChild(save);

    /* 原有的「自动换行」按钮继续可用，顺带同步到 textarea */
    var tgl = UI.$('#wraptgl', tools);
    if (tgl) tgl.addEventListener('click', function () {
      var on = isCodeWrap();
      ta.style.whiteSpace = on ? 'pre-wrap' : 'pre';
      ta.style.wordBreak = on ? 'break-word' : 'normal';
      ta.style.overflowX = on ? 'hidden' : 'auto';
      ta.setAttribute('wrap', on ? 'soft' : 'off');
      /* 高亮层跟着切折行，行号才不会和正文各走各的 */
      ed.classList.toggle('wrap', on);
      paintHl();
      /* 折行数变了，高度跟着重算：wrap 下长行会多占好几行 */
      fit();
    });

    function restore(newText) {
      if (newText) linesEl.innerHTML = codeRowsHtml(highlightLines(newText, name));
      if (ed.parentNode) ed.parentNode.replaceChild(linesEl, ed);
      if (cancel.parentNode) cancel.parentNode.removeChild(cancel);
      if (save.parentNode) save.parentNode.removeChild(save);
      host.removeAttribute('data-quick');
      if (!host.getAttribute('data-inline')) document.documentElement.removeAttribute('data-editing');
      /* 「源码」是我们替他切的（他本来在看渲染稿）：取消就回到渲染稿，
         不要把人丢在一个他从没点过的源码页上 */
      if (inMdRender) {
        host.removeAttribute('data-md-back');
        var back = UI.$('button[data-mdv="render"]', host);
        if (back) back.click();
      }
    }
    cancel.onclick = function () { restore(null); };

    /* sha 后台取；双击这一刻不等待任何网络请求，先让键盘弹出来。 */
    var sha = null;
    readFileText(repo, ref, path).then(function (r) {
      if (r) sha = r.sha;
    }).catch(function () {});

    save.onclick = function () {
      var content = ta.value;
      if (content === text) return UI.toast(window.I18n.t('内容没有变化'));
      /* 光标先收回来：下一步之后这一块 DOM 整个换成编辑页 */
      try { ta.blur(); } catch (err) {
    }
      var open = function (s) {
        host.removeAttribute('data-quick');
        startInlineEdit(repo, ref, path, box, { text: content, sha: s });
      };
      /* sha 正常早就跟着第一次读取回来了；没回来就再取一趟 ——
         编辑页的 PUT 少它就是「新建文件」，撞上 422。 */
      if (sha) return open(sha);
      UI.loading(true);
      readFileText(repo, ref, path).then(function (r) {
        UI.loading(false);
        if (!r) return UI.toast(window.I18n.t('拿不到文件版本，请改用「编辑」按钮或网页端处理'));
        open(r.sha);
      }).catch(function (err) {
        UI.loading(false);
        UI.toast(window.I18n.t('读取文件失败：') + (err && err.message ? err.message : err));
      });
    };

    try { ta.focus(); ta.setSelectionRange(at, at); } catch (err) {
    }
    /* 进编辑就把页面滚到光标那行：现在页面滚得动了（上面那段注释），
       顺手把标题 / Star 那行顶出屏幕 —— 这一步以前做了也没效果。
       260ms 那次是等键盘动画结束（app.js 里那套 --kb 也是按这个节奏量的）。 */
    UI.editReveal(ta, at);
    setTimeout(function () { if (ta.parentNode) UI.editReveal(ta, at); }, 260);
    return true;   /* 已接管：调用方（菜单「编辑」）不要再退回整页编辑 */
  }

  /** 文件「编辑」页。preset 是就地编辑那边「下一步」带过来的当前内容：
   *  有它就不再读一遍原文（用户手上的版本才是要提交的），只剩 sha 要落地。
   *  @param {{text:string, sha?:string}} [preset] */
  function startInlineEdit(repo, ref, path, box, preset) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    if (!canPush(repo)) return UI.toast(window.I18n.t('没有该仓库的写入权限'));
    var host = UI.$('#fbody', box);
    if (!host || host.getAttribute('data-inline') === '1') return;
    UI.loading(true);
    var reading = preset
      ? (preset.sha ? Promise.resolve({ text: preset.text, sha: preset.sha })
                    : readFileText(repo, ref, path).then(function (r) {
                        return { text: preset.text, sha: r ? r.sha : null };
                      }))
      : readFileText(repo, ref, path);
    Promise.all([reading, loadBranchNames(repo, ref)])
      .then(function (rs) {
        UI.loading(false);
        var f = rs[0];
        if (!f) return UI.toast(window.I18n.t('这个文件超过 1MB 或是二进制，无法在线编辑'));
        paintInlineEditor(repo, ref, path, box, f, rs[1], !!preset);
      })
      .catch(function (e) {
        UI.loading(false);
        UI.toast(window.I18n.t('读取文件失败：') + e.message);
      });
  }

  function paintInlineEditor(repo, ref, path, box, f, branches, hideBody) {
    var host = UI.$('#fbody', box);
    if (!host) return;
    var name = path.split('/').pop();
    var text = f.text;
    host.setAttribute('data-inline', '1');
    /* 编辑页同样算编辑态：底栏让位，整屏留给编辑器和键盘 */
    document.documentElement.setAttribute('data-editing', '1');

    /* hideBody：从「就地改字 → 下一步」过来时，内容已经在上一屏改完了，
       这一页只剩「提交到哪个分支 + 提交信息」。再把整段正文铺一遍，
       只会让人以为要改第二遍，还得滚过几屏代码才够得着提交按钮。 */
    var editorHtml = hideBody ? '' : (
      '<div class="editor' + (isCodeWrap() ? ' wrap' : '') + '" id="ie-ed" style="font-size:var(--code-font, 13px)">' +
        '<div class="ed-hl" aria-hidden="true"><div class="ed-inner" id="ie-hl"></div></div>' +
        '<textarea class="ed-ta" id="ie-body" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off"></textarea>' +
      '</div>');

    host.innerHTML =
      '<div class="inline-edit" style="padding:10px 12px">' +
        '<div class="field"><label>' + window.I18n.t('提交到分支') + '</label>' +
          branchSelectHtml('ie-branch', branches, ref) +
          '<div class="hint">' + window.I18n.t('换成本仓库其他分支就能把改动提交过去；当前分支以外的分支需要有写权限。') + '</div></div>' +
        '<div class="field"><label>' + window.I18n.t('提交信息') + ' <span style="color:var(--danger)">*</span></label>' +
          UI.input({ id: 'ie-msg', placeholder: 'Update ' + name }) +
          (hideBody ? '<div class="hint">' + window.I18n.t('内容已在上一屏改好，这里只确认分支与提交信息。') + '</div>' : '') +
        '</div>' +
        /* 不铺正文时，「多大一版」这一行提到按钮上面：先看清提交的是什么，再按提交 */
        (hideBody ? '<div class="hint" id="ie-stat"></div>' : '') +
        '<div class="rowflex" style="justify-content:flex-end;gap:8px;margin-bottom:6px">' +
          (hideBody ? '' : '<button class="btn sm" id="ie-wrap"></button>') +
          '<button class="btn sm" id="ie-cancel">' + window.I18n.t('取消') + '</button>' +
          '<button class="btn sm primary" id="ie-save">' + window.I18n.t('提交更改') + '</button>' +
        '</div>' +
        editorHtml +
        (hideBody ? '' : '<div class="hint" id="ie-stat"></div>') +
      '</div>';

    var ta = hideBody ? null : UI.$('#ie-body', host);
    var hl = hideBody ? null : UI.$('#ie-hl', host);
    var edEl = hideBody ? null : UI.$('#ie-ed', host);
    var wbtn = hideBody ? null : UI.$('#ie-wrap', host);
    var stat = UI.$('#ie-stat', host);

    function syncScroll() {
      hl.style.transform = 'translate(' + (-ta.scrollLeft) + 'px,' + (-ta.scrollTop) + 'px)';
    }
    function renderHl() {
      hl.innerHTML = codeRowsHtml(highlightLines(ta.value, name));
      syncScroll();
    }
    /* 不显示正文时，这一行改成「这一版内容有多大」—— 让人知道提交的是什么，
       又不用再看一遍代码 */
    function statText(v) {
      return v.split('\n').length + window.I18n.t(' 行 · ') + U.bytes(v.length) +
        (hideBody ? window.I18n.t(' · 已修改') : (v === text ? window.I18n.t(' · 未修改') : ''));
    }
    function updStat() { stat.textContent = statText(hideBody ? text : ta.value); }
    function paintWrap() {
      var on = isCodeWrap();
      edEl.classList.toggle('wrap', on);
      ta.setAttribute('wrap', on ? 'soft' : 'off');
      wbtn.innerHTML = window.icon('three-bars', 13) + ' ' +
        (on ? window.I18n.t('不换行') : window.I18n.t('自动换行'));
    }
    if (!hideBody) {
      ta.value = text;
      paintWrap();
      renderHl();
      var hlTimer = null;
      ta.oninput = function () {
        updStat();
        if (hlTimer) clearTimeout(hlTimer);
        hlTimer = setTimeout(renderHl, 150);
      };
      ta.onscroll = syncScroll;
      wbtn.onclick = function () { setCodeWrap(!isCodeWrap()); paintWrap(); renderHl(); };
    }
    updStat();

    UI.$('#ie-cancel', host).onclick = function () { window.Router.reload(); };
    UI.$('#ie-save', host).onclick = function () {
      var msg = UI.$('#ie-msg', host).value.trim() || ('Update ' + path);
      var branch = UI.$('#ie-branch', host).value || repo.default_branch;
      var content = hideBody ? text : ta.value;
      /* 内容在上一屏已经确认改过了，这里只可能「换分支」；不再拿内容比对拦人 */
      if (!hideBody && content === text && branch === ref) return UI.toast(window.I18n.t('内容没有变化'));
      UI.loading(true);
      var payload = { message: msg, content: b64(content), branch: branch };
      var getSha = branch === ref
        ? Promise.resolve(f.sha)
        : readFileText(repo, branch, path).then(function (r) { return r ? r.sha : null; });
      getSha.then(function (s) {
        if (s) payload.sha = s;
        return window.API.put('/repos/' + repo.full_name + '/contents/' + encodePath(path), payload);
      }).then(function () {
        UI.loading(false);
        UI.toast(window.I18n.t('已提交更改'));
        try { window.App.cacheDel('repo_' + repo.full_name); } catch (e) {
    }
        window.Router.go(refUrl(repo, 'blob', path, branch));
        window.Router.reload();
      }).catch(function (e) {
        UI.loading(false);
        UI.toast(window.I18n.t('提交失败：') +
          (e.status === 422 ? window.I18n.t('无写入权限或内容与分支不匹配') : e.message));
      });
    };
    if (ta) { try { ta.focus(); ta.setSelectionRange(0, 0); } catch (e) {
    } }
  }

  /** 新建文件：从目录页的「＋」进入，dirpath 决定默认落在哪个目录 */
  function newFile(repo, ref, dirpath) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    if (!canPush(repo)) return UI.toast(window.I18n.t('没有该仓库的写入权限'));
    UI.loading(true);
    loadBranchNames(repo, ref).then(function (bs) {
      UI.loading(false);
      openEditor(repo, ref, { isNew: true, path: (dirpath ? dirpath + '/' : ''), branches: bs });
    });
  }

  window.editFile = editFile;
  window.newFile = newFile;

  /**
   * 这个名字像不像「系统的不透明 id」而不是真文件夹名。
   *
   * 判据故意窄：要么带 file_ 前缀，要么长且只由 base64 字符组成、没有空格 ——
   * 正常文件夹名（含中文、空格、点）一律不判可疑，免得天天弹提示。
   */
  function looksLikeOpaqueId(name) {
    var n = String(name || '');
    if (!n) return false;
    if (/^(file|raw|msf|content)[_:-]/i.test(n)) return true;
    if (n.length >= 32 && /^[A-Za-z0-9+/=_-]+$/.test(n) && n.indexOf(' ') < 0) return true;
    return false;
  }

  /* ============ 上传失败怎么讲清楚 ============
   * 上传失败有三种完全不同的原因，处置办法也完全不同：
   *   · 网络/限流（transient）—— 等一会儿重试就行；
   *   · 没权限 —— 换个有写权限的仓库或分支；
   *   · 被仓库规则拦下（push protection：内容里检出密钥）—— 重试一万次也过不去，
   *     要么改文件内容，要么去 GitHub 仓库设置里放行。
   * toast 只有两行，塞 6 个文件名必然被截断；而且用户最先想知道的是
   * 「这属于哪种、我该做什么」，所以把清单和处置建议放进可滚动的弹层。
   */
  /**
   * 把 GitHub 的错误响应整理成「一句原因 + 是否被仓库规则拦下」。
   *
   * 为什么单独一份：422 的原因差得很远 —— 没权限、内容不合法、或者
   * push protection 在文件里检出了密钥。只看 message 全都长成
   * 「Repository rule violations found」，用户完全不知道该做什么。
   * 真正的线索在 errors[]（例：Secret detected in content）。
   */
  function parseApiError(status, body) {
    var T = window.I18n.t;
    var msg = '', details = [];
    try {
      var b = JSON.parse(body || '{}') || {};
      msg = b.message || '';
      (b.errors || []).forEach(function (x) {
        var t = (x && (x.message || x.code)) || '';
        if (t && details.indexOf(t) < 0) details.push(t);
      });
    } catch (e) {
    }
    var low = (msg + ' ' + details.join(' ')).toLowerCase();
    /* 只认真正的「密钥」字样。不能拿「Repository rule violations found」
       当判据 —— 分支保护、提交信息规范也回这句，把它们都说成「检出密钥」
       等于给用户指错方向。 */
    var blocked = (status === 422 || status === 409) &&
      (low.indexOf('secret') >= 0 || low.indexOf('push protection') >= 0);
    var reason;
    if (blocked) reason = T('内容里检测到疑似密钥');
    else if (msg && details.length) reason = msg + '（' + details.join('；') + '）';
    else reason = msg || details.join('；') || ('HTTP ' + status);
    return { message: msg, details: details, blocked: blocked, reason: reason };
  }

  function uploadFailReason(x) {
    var T = window.I18n.t;
    if (!x || !x.error) return T('未知错误');
    if (x.error.blocked) return T('内容里检测到疑似密钥');
    var r = x.error.reason || x.error.message || T('未知错误');
    var p = (x.item && x.item.path) || '';
    /* error.message 自带「上传 xxx 失败：」前缀，清单里已经写了文件名，去掉免得重复 */
    var pre = window.I18n.t('上传 ') + p + window.I18n.t(' 失败：');
    if (p && r.indexOf(pre) === 0) r = r.slice(pre.length);
    return r;
  }

  function uploadFailSummary(failed) {
    var T = window.I18n.t;
    var blocked = [], other = [];
    (failed || []).forEach(function (x) {
      var line = '· ' + (((x.item && x.item.path) || '?')) + '：' + uploadFailReason(x);
      if (x.error && x.error.blocked) blocked.push(line);
      else other.push(line);
    });
    var out = {
      head: '', body: '', blocked: blocked.length, total: blocked.length + other.length
    };
    if (blocked.length) {
      out.head = window.tf('{n} 个文件被仓库规则拦下', { n: blocked.length });
      out.body = blocked.join('\n') +
        '\n\n' + T('这不是网络问题，重试也不会通过。三种处理办法：') +
        '\n' + T('1. 打开这些文件，把里面的密钥删掉或换成占位符，再上传一次；') +
        '\n' + T('2. 或到 GitHub 网页端这个仓库的 Settings → Code security 里，对这次检测点「允许」，再回来上传；') +
        '\n' + T('3. 也可以先把其他文件传上去，这几个之后单独处理。');
      if (other.length) {
        out.body += '\n\n' + window.tf('另外 {n} 个没传成功：', { n: other.length }) + '\n' +
          other.join('\n');
      }
    } else {
      out.head = window.tf('{n} 个文件没传成功', { n: other.length });
      out.body = other.join('\n');
    }
    return out;
  }

  /** 长清单弹层：能滚动、能选中复制（toast 做不到） */
  function showUploadFail(sum) {
    if (!sum) return;
    UI.sheet({
      title: sum.head,
      body: '<pre style="white-space:pre-wrap;word-break:break-all;font-size:13px;' +
        'line-height:1.65;margin:0;color:var(--fg)">' + window.Util.esc(sum.body) + '</pre>',
      foot: UI.sheetFoot({ cancel: window.I18n.t('知道了') }),
      onMount: function (body, close) {
        /* sheetFoot 只负责画按钮，点击要自己接（UI.sheet 不替调用方绑 data-no） */
        var no = document.getElementById('sheet-root').querySelector('[data-no]');
        if (no) no.onclick = close;
      }
    });
  }

  /* ============ 上传文件到仓库（对标官网 Add file → Upload files） ============ */
  function uploadFile(repo, ref, dirpath) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    if (!window.Native.canPick()) {
      return UI.confirm(window.I18n.t('需要应用内支持'),
        window.I18n.t("当前环境无法选择本地文件。请安装最新版应用后重试。"), window.I18n.t('知道了')).then(function () {});
    }
    var MAX = 25 * 1024 * 1024;   // 与官网网页上传的单文件上限一致
    /* 原生 FilePick.MAX_TREE_FILES 的镜像 —— 两边必须一致：
       那边列到这么多就停，这边据此判断「是被截断了」而不是「就这么些」 */
    var MAX_TREE_FILES = 600;
    var file = null;      // 单文件模式（pickFile 的结果）
    var folder = null;    // 文件夹模式：{folder:true, name, uri}
    var files = null;     // 文件夹展开后的文件清单（含相对路径）

    var body =
      window.I18n.t('<div class="field"><label>选择文件或文件夹 <span style="color:var(--danger)">*</span></label>') +
      '<div class="upload-box">' +
      '<div style="display:flex;gap:8px">' +
      '<button class="btn block" style="flex:1" id="uf-pick">' + window.icon('upload', 15) + window.I18n.t(' 选择文件</button>') +
      '<button class="btn block" style="flex:1" id="uf-folder">' + window.icon('upload', 15) + window.I18n.t(' 选择文件夹</button>') +
      '</div>' +
      '<div id="uf-file" class="upload-list"></div>' +
      window.I18n.t('<div class="hint">单个文件不超过 25MB、最多 600 个；选文件夹会连同子目录一起上传，文件夹名成为仓库里的顶层目录，整批一次提交。</div>') +
      '</div></div>' +
      window.I18n.t('<div class="field"><label>上传到目录</label>') +
      UI.input({ id: 'uf-dir', mono: 1, value: dirpath || '', placeholder: window.I18n.t('留空则上传到仓库根目录') }) + '</div>' +
      window.I18n.t('<div class="field"><label>提交信息 <span style="color:var(--danger)">*</span></label>') +
      UI.input({ id: 'uf-msg', placeholder: 'Add files via upload' }) + '</div>' +
      window.I18n.t('<div class="field"><label>分支</label>') +
      UI.input({ id: 'uf-branch', mono: 1, value: ref || repo.default_branch }) + '</div>' +
      /* 上传进度。以前整段时间只有一个转圈的 indeterminate 条，
         文件一多用户完全不知道进行到哪了 —— 「慢」里有一半是这个造成的。
         现在明确写出「第几个 / 共几个 + 百分比」。 */
      '<div class="field" id="uf-progwrap" hidden>' +
      '<div class="up-prog"><div class="up-prog-bar" id="uf-progbar"></div></div>' +
      window.I18n.t('<div class="hint" id="uf-progtxt">准备中…</div></div>') +
      /* 上传为什么比下载慢，得说清楚 —— 不然用户只会觉得「这软件有毛病」：
         下载走系统 DownloadManager（多线程、系统级调优），
         上传走 GitHub Contents API，必须先 Base64 编码（体积 +33%），
         且只能单请求提交。17MB 的 APK 实际要传约 23MB。 */
      '<div class="field" id="uf-whywrap" hidden>' +
      '<div class="hint" id="uf-why"></div></div>';

    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: window.I18n.t("上传文件"), full: true, body: body,
      foot: UI.sheetFoot({ ok: window.I18n.t('提交') }),
      onMount: function () {
        var fileEl = root.querySelector('#uf-file');
        var pick = root.querySelector('#uf-pick');
        var folderBtn = root.querySelector('#uf-folder');
        var progWrap = root.querySelector('#uf-progwrap');
        var progBar = root.querySelector('#uf-progbar');
        var progTxt = root.querySelector('#uf-progtxt');
        var whyWrap = root.querySelector('#uf-whywrap');
        var whyEl = root.querySelector('#uf-why');

        /* 把「为什么要传这么多」摆出来。
           Base64 让体积涨 33%，这是 Contents API 的硬性要求，绕不过去；
           不说的话，用户看到 17MB 的文件传半天只会以为软件有问题。 */
        function showWhy(bytes) {
          if (!whyWrap || !whyEl) return;
          var wired = Math.round(bytes * 4 / 3);
          whyWrap.hidden = false;
          whyEl.textContent = window.I18n.t("Base64 编码后实际上传 ") + U.bytes(wired) +
            window.I18n.t("（比 ") + U.bytes(bytes) + window.I18n.t(" 多约 33%），单请求提交。") +
            window.I18n.t("下载走系统服务（多线程），上传受限于此，会慢一些。");
        }

        /* 进度条：finished/total 明确给出；百分比按文件个数算。
           不按字节算是因为拿不到每个文件的实时传输字节数，
           按个数算是诚实且有意义的近似（用户关心的是「还剩几个」）。 */
        function showProg(finished, total) {
          if (!progWrap) return;
          progWrap.hidden = false;
          var pct = total ? Math.round(finished / total * 100) : 0;
          if (progBar) progBar.style.width = pct + '%';
          if (progTxt) {
            progTxt.textContent = total
              ? (window.I18n.t('已上传 ') + finished + ' / ' + total + '（' + pct + '%）')
              : window.I18n.t("处理中…");
          }
        }
        function hideProg() {
          if (progWrap) progWrap.hidden = true;
        }

        function paint() {
          pick.textContent = file ? window.I18n.t("重新选择文件") : window.I18n.t("选择文件");
          folderBtn.textContent = folder ? window.I18n.t("更换文件夹") : window.I18n.t("选择文件夹");
          if (file) {
            fileEl.innerHTML = '<div class="upload-item">' +
              '<span class="fi">' + window.icon('file', 18) + '</span>' +
              '<span class="grow"><span class="fn">' + U.esc(file.name) + '</span>' +
              '<span class="fs">' + U.bytes(file.size) + ' · ' + U.esc(file.mime) + '</span></span></div>';
          } else if (folder && files) {
            var total = 0;
            files.forEach(function (f) { total += f.size; });
            var preview = files.slice(0, 3).map(function (f) { return f.path; }).join(' · ');
            fileEl.innerHTML = '<div class="upload-item">' +
              '<span class="fi">' + window.icon('file', 18) + '</span>' +
              '<span class="grow"><span class="fn">' + U.esc(folder.name) + '/</span>' +
              '<span class="fs">' + files.length + window.I18n.t(' 个文件 · ') + U.bytes(total) +
              (preview ? ' · ' + U.esc(preview) + (files.length > 3 ? ' …' : '') : '') +
              '</span></span></div>';
          } else {
            fileEl.innerHTML = '';
          }
        }

        pick.onclick = function () {
          window.Native.pickFile('*/*').then(function (meta) {
            if (!meta) return;
            if (meta.size > MAX) return UI.toast(window.I18n.t("文件过大（") + U.bytes(meta.size) + window.I18n.t("），请控制在 25MB 内"));
            file = meta;
            folder = null; files = null;    // 两种模式互斥
            showWhy(meta.size);
            paint();
          }).catch(function (e) {
            if (e.message !== window.I18n.t('选择文件超时')) UI.toast(window.I18n.t("选择失败：") + e.message);
          });
        };

        folderBtn.onclick = function () {
          window.Native.pickFolder().then(function (meta) {
            if (!meta) return;
            UI.loading(true);
            return window.Native.listFolder(meta.uri).then(function (list) {
              UI.loading(false);
              if (!list.length) { UI.toast(window.I18n.t("这个文件夹里没有文件")); return; }
              file = null;
              folder = meta;
              files = list;
              /* 文件夹名要成为仓库里的顶层目录 —— 选完就顺手填进「上传到目录」，
                 用户看得见、也改得掉（和官网拖文件夹上传一致）。
                 已经手改过那一栏就不动它，免得覆盖用户的输入。 */
              var dirEl = root.querySelector('#uf-dir');
              if (dirEl) {
                var nowDir = String(dirEl.value || '').trim().replace(/^\/+|\/+$/g, '');
                var homeDir = String(dirpath || '').replace(/^\/+|\/+$/g, '');
                if (!nowDir || nowDir === homeDir) {
                  dirEl.value = homeDir ? homeDir + '/' + meta.name : meta.name;
                }
              }
              var tb = 0; files.forEach(function (f) { tb += f.size; });
              showWhy(tb);
              /* 原生最多列 600 个（回执要过 Binder），到此为止就是「被截断了」，
                 得说出来 —— 不然用户以为整个文件夹都传上去了 */
              if (files.length >= MAX_TREE_FILES) {
                UI.toast(window.tf('文件太多，只取了前 {n} 个，请分批上传', { n: MAX_TREE_FILES }));
              } else if (looksLikeOpaqueId(meta.name)) {
                /* 有的文件提供方不给真名字，只给一串 id（原生已尽量解出真名，
                   但万一没解出来，这串会原样变成仓库里的目录名）。
                   提前说一句，比传完发现目录名不对要好。 */
                UI.toast(window.I18n.t('文件夹名可能不可靠，可在「上传到目录」里改成你要的名字'));
              }
              paint();
            });
          }).catch(function (e) {
            UI.loading(false);
            if (e.message !== window.I18n.t('选择文件夹超时')) UI.toast(window.I18n.t("选择失败：") + e.message);
          });
        };

        /* ───────── 文件夹上传：整批文件合成**一个提交**（对齐官网） ─────────
         *
         * 逐文件 PUT Contents API 会刷出 N 个提交，历史没法看。
         * 官网网页上传是把整批文件放进同一个 commit —— 用 Git Data API 复刻：
         *   1) 每个文件 POST /git/blobs（内容走原生流式 b64，前端只拿 sha）
         *   2) 读分支顶端 commit → 它的 tree（作 base_tree）
         *   3) POST /git/trees：以 base_tree 为底，把整批文件一次性挂上
         *      （子目录路径自动创建中间节点，与官网一致）
         *   4) POST /git/commits → PATCH ref
         * 全程原子：中途失败仓库不会有半套文件。
         */
        /* ═══ 限流闸门 ═══

           「单文件成功、文件夹失败」的头号嫌疑就是它。

           GitHub 的次级限流**不看量看行为** —— 官方文档点名「100 个并发
           请求 + 立即重试」是坏模式：主配额还剩一大截，也可能因为请求
           太急被掐 403。单文件只发一个请求，永远撞不上；文件夹一次几百
           个 POST，正中这条枪口。

           所以每个响应都要过一遍这里，把 remaining / reset / retry-after
           记下来，后面该等就等。 */
        var rateGate = { notBefore: 0 };
        /* 成批 POST 之间至少留一点空隙（官方建议 1 秒；这里取 120ms ——
           3 路并发下 235 个文件总共也就多花几秒，但足以避免被判成
           「请求太急」）。 */
        var MIN_GAP_MS = 120;
        var lastPostAt = 0;
        function noteRate(h) {
          if (!h) return;
          var retryAfter = h['retry-after'];
          if (retryAfter != null && +retryAfter > 0) {
            rateGate.notBefore = Math.max(rateGate.notBefore, Date.now() + (+retryAfter) * 1000);
          }
          var rem = h['x-ratelimit-remaining'];
          var reset = h['x-ratelimit-reset'];
          if (rem != null && +rem <= 10 && reset) {
            rateGate.notBefore = Math.max(rateGate.notBefore, (+reset) * 1000);
          }
        }
        function waitRate() {
          var now = Date.now();
          var wait = Math.max(rateGate.notBefore - now, (lastPostAt + MIN_GAP_MS) - now);
          lastPostAt = now + Math.max(0, wait);
          if (wait <= 0) return Promise.resolve();
          /* 最多等 60 秒：再久用户也等不起，宁可让它失败后重试 */
          return new Promise(function (r) { setTimeout(r, Math.min(wait, 60000)); });
        }

        /* ═══ 重试只认「瞬时错误」═══

           status 0（链路断了 / 超时）、429、5xx 是服务端或网络的一时毛病，
           退避一下再试通常就成了。403 要细分：配额真的用光了（remaining=0）
           属于「等一会儿就好」，跟 429 一样处理；没写权限那种 403 不是。

           其余 4xx 一律不重试 —— 401 没权限、404 路径不存在、422 内容
           不合法，重试一万次结果一样，还白白烧配额、拖慢整批。这种必须
           立刻停，把 GitHub 返回的真实报错原样报给用户，而不是甩一句
           光秃秃的「HTTP 422」让人猜。 */
        function isTransient(status, h) {
          if (status === 0 || status === 429) return true;
          if (status === 500 || status === 502 || status === 503 || status === 504) return true;
          if (status === 403) {
            var rem = h && h['x-ratelimit-remaining'];
            /* remaining 明确为 0 = 配额耗尽，等 reset 之后还能继续 */
            return rem != null && +rem <= 0;
          }
          return false;
        }

        var MAX_BLOB_TRY = 3;

        function postBlobRetry(f, hdr) {
          var url = 'https://api.github.com/repos/' + repo.full_name + '/git/blobs';
          var attempt = 0;
          function once() {
            attempt++;
            return waitRate().then(function () {
              /* ⚠️ /git/blobs 只认 POST。
                 以前这里走的是写死 PUT 的那条桥，GitHub 把
                 「PUT /repos/o/r/git/blobs」当成不存在的路由，回 404 Not Found，
                 于是整批文件全挂在「上传 X 失败：Not Found」上。 */
              return window.Native.uploadMultipartB64(url, f.uri, hdr,
                '{"content":"', '","encoding":"base64"}', 'POST');
            }).then(function (res) {
              noteRate(res && res.headers);
              var st = res ? res.status : 0;
              if (st >= 200 && st < 300) {
                var sha = null;
                try { sha = (JSON.parse(res.body) || {}).sha; } catch (e) {
    }
                if (sha) return sha;
                var e0 = new Error(window.I18n.t('上传 ') + f.path + window.I18n.t(" 失败：没有返回 sha"));
                e0.transient = true;
                throw e0;
              }
              var pe = parseApiError(st, res.body);
              var e1;
              if (pe.blocked) {
                /* 被仓库规则拦下：重试一万次也一样，别让它进重试队列 */
                e1 = new Error(window.I18n.t('上传 ') + f.path +
                  window.I18n.t(' 被仓库规则拦下：') + pe.reason);
                e1.blocked = true;
                e1.reason = pe.reason;
              } else {
                e1 = new Error(window.I18n.t('上传 ') + f.path + window.I18n.t(" 失败：") + pe.reason);
                e1.reason = pe.reason;
              }
              e1.transient = pe.blocked ? false : isTransient(st, res && res.headers);
              e1.status = st;
              throw e1;
            });
          }
          function loop() {
            return once().catch(function (e) {
              if (!e || !e.transient) throw e;
              if (attempt >= MAX_BLOB_TRY) throw e;
              /* 指数退避 2s / 4s，加一点随机抖动 ——
                 不然几路并发会同时重试，齐刷刷再撞一次墙。 */
              var d = 2000 * Math.pow(2, attempt - 1) + Math.random() * 800;
              return new Promise(function (r) { setTimeout(r, d); }).then(loop);
            });
          }
          return loop();
        }

        /* ═══ 远程 tree：path → sha，用来跳过没变过的文件 ═══

           整批失败的概率是 1-(1-p)^N。降低 N 比降低 p 更见效 ——
           传一批文件时，里头常常有一大半仓库里已经有、内容一模一样，
           这些请求本来就不该发。

           truncated 说明文件太多没列全：宁可全传，也不能拿残缺的映射
           去判断「这个不用传」，那会真的漏文件。 */
        function loadRemoteTree(branch) {
          return window.API.get('/repos/' + repo.full_name + '/git/trees/' + branch,
            { recursive: 1 }, { cache: 0 }).then(function (r) {
              var map = Object.create(null);
              if (r && r.data && !r.data.truncated) {
                (r.data.tree || []).forEach(function (t) {
                  if (t && t.type === 'blob' && t.path) map[t.path] = t.sha;
                });
              }
              return map;
            }).catch(function () { return Object.create(null); });
        }

        /* 落库不再分批：commitUploads 每层都重建一棵完整 tree，
           「加分批」反而会让后一批把前一批建好的目录盖掉（见那边的注释）。 */

        /** 这一批里「仓库已有、跳过没传」的数量 */
        var skipped = 0;

        function uploadTree(branch, msg, items, dir, onProgress) {
          var hdr = {
            'Authorization': 'Bearer ' + window.Session.token,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/json'
          };
          var entries = [];
          skipped = 0;
          /* 文件夹上传把并发压到 3 路。
             4 路在单文件场景无所谓，但一次几百个 POST 时，并发越高越像
             「请求洪水」，越容易触发次级限流。慢一点，反而更快完成。 */
          var lanes = Math.min(UPLOAD_CONCURRENCY, 3);
          return loadRemoteTree(branch).then(function (remote) {
            return mapLimit(items, lanes, function (f) {
              var full = (dir ? dir + '/' : '') + f.path;
              return window.Native.gitBlobSha(f.uri).then(function (local) {
                /* 仓库里已有、内容一模一样 —— 不用传，直接复用它的 sha */
                if (local && remote[full] && remote[full] === local) {
                  entries.push({ path: full, mode: '100644', type: 'blob', sha: local });
                  skipped++;
                  return local;
                }
                return postBlobRetry(f, hdr).then(function (sha) {
                  entries.push({ path: full, mode: '100644', type: 'blob', sha: sha });
                  return sha;
                });
              });
            }, onProgress);
          }).then(function (r) {
            /* 失败隔离：一个文件传不上去，不该连累其余的。
               以前是「有失败 → 整批不提交」，234 个成功也白传。
               现在成功的照常提交，失败的列出来告诉用户。 */
            if (!entries.length) {
              /* 一个都没传上去：结论 + 清单交给弹层，toast 只说这一句 */
              var sumAll = uploadFailSummary(r.failed);
              var e0 = new Error(window.tf('{n} 个文件都没传上去', { n: sumAll.total }));
              e0.detail = sumAll;
              throw e0;
            }
            /* 文件都传完了，剩下一段是「建树 + 提交」—— 这段时间不刷进度条，
               用户会以为卡住了，明确说一句正在进行哪一步 */
            if (onProgress) {
              onProgress(items.length, items.length);
            }
            var pt = root.querySelector('#uf-progtxt');
            if (pt) pt.textContent = window.I18n.t('正在整理目录并提交…');
            return commitUploads(repo, branch, msg, entries).then(function () {
              if (r.failed.length) {
                /* 提交成功了，但有部分文件没传上去 —— 说清楚，别假装没事 */
                var sumPart = uploadFailSummary(r.failed);
                var e = new Error(window.tf('已提交 {ok} 个，{bad} 个没传上去',
                  { ok: entries.length, bad: r.failed.length }));
                e.partial = true;
                e.detail = sumPart;
                throw e;
              }
              return null;
            });
          });
        }

        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        /* 提交按钮只认一次：连点两下会真发两轮上传 —— 第二轮的文件仓库里可能
           已经有了，白烧一遍配额，历史里还多出一条空提交 */
        var submitting = false;
        var yesBtn = root.querySelector('[data-yes]');
        yesBtn.onclick = function () {
          if (submitting) return;
          var dir = root.querySelector('#uf-dir').value.trim().replace(/^\/+|\/+$/g, '');
          var branch = root.querySelector('#uf-branch').value.trim() || repo.default_branch;

          function lock() {
            submitting = true;
            yesBtn.disabled = true;
            yesBtn.style.opacity = '.55';
          }
          function unlock() {
            submitting = false;
            yesBtn.disabled = false;
            yesBtn.style.opacity = '';
          }

          /* ═══ 文件夹模式 ═══ */
          if (folder) {
            if (!files || !files.length) return UI.toast(window.I18n.t("请先选择文件夹"));
            var tooBig = files.filter(function (f) { return f.size > MAX; });
            var items = files.filter(function (f) { return f.size <= MAX; });
            if (!items.length) return UI.toast(window.I18n.t("文件都超过 25MB，无法上传"));
            var msg = root.querySelector('#uf-msg').value.trim() || 'Add files via upload';

            lock();
            UI.loading(true);
            showProg(0, items.length);
            uploadTree(branch, msg, items, dir, showProg).then(function () {
              UI.loading(false);
              hideProg();
              UI.closeSheet();
              /* 说清楚实际传了几个 —— 跳过的是仓库里已有且内容没变的，
                 那不是漏传，是本来就不用传 */
              var real = items.length - skipped;
              UI.toast(window.tf('已上传 {n} 个文件', { n: real }) +
                (skipped > 0 ? '（' + skipped + window.I18n.t(" 个与仓库一致，已跳过）") : '') +
                (tooBig.length ? '（' + tooBig.length + window.I18n.t(" 个超限文件已跳过）") : ''));
              try { window.App.cacheDel('repo_' + repo.full_name); } catch (e) {
    }
              window.Router.go('/' + repo.full_name + '/tree/' + encodeURIComponent(branch) +
                (dir ? '/' + encodePath(dir) : ''));
              window.Router.reload();
            }).catch(function (e) {
              UI.loading(false);
              hideProg();
              unlock();
              /* 整批内容和仓库里一模一样：没有东西可提交，这不是失败 */
              if (e && e.nochange) {
                UI.closeSheet();
                UI.toast(window.I18n.t('文件已在仓库里，内容一致，没有改动'));
                return;
              }
              /* partial = 部分成功：已经提交的那批保留，只是有几个文件没上去。
                 这种情况要关掉弹层并刷新 —— 仓库里确实有东西进去了，
                 停在原页面会让人以为全失败了。 */
              if (e && e.partial) {
                UI.closeSheet();
                try { window.App.cacheDel('repo_' + repo.full_name); } catch (er) {
    }
                window.Router.go('/' + repo.full_name + '/tree/' + encodeURIComponent(branch) +
                  (dir ? '/' + encodePath(dir) : ''));
                window.Router.reload();
                UI.toast(e.message || window.I18n.t('未知错误'));
                /* 路由换页会把所有弹层关掉，所以清单等页面渲染完再开 */
                if (e.detail) {
                  var det = e.detail;
                  setTimeout(function () { showUploadFail(det); }, 700);
                }
                return;
              }
              /* 全失败且原因不止一句（多数是被仓库规则拦下）：清单走弹层，
                 toast 那两行放不下文件名和处置办法 */
              if (e && e.detail) {
                showUploadFail(e.detail);
                return;
              }
              UI.toast(window.I18n.t('上传失败：') + (e && e.message ? e.message : window.I18n.t('未知错误')));
            });
            return;
          }

          /* ═══ 单文件模式 ═══ */
          if (!file) return UI.toast(window.I18n.t("请先选择文件"));
          var msg = root.querySelector('#uf-msg').value.trim();
          if (!msg) msg = 'Add ' + file.name + ' via upload';
          var path = (dir ? dir + '/' : '') + file.name;

          lock();
          UI.loading(true);
          showProg(0, 1);
          var existed = false;
          // 1) 若文件已存在，需要先取 sha（走更新而非新建）
          window.API.get('/repos/' + repo.full_name + '/contents/' + encodePath(path),
            { ref: branch }, { cache: 0 }).catch(function (e) {
              // 404 = 文件还不存在，属于正常的新建上传，不能当成失败
              if (e && (e.status === 404 || e.status === 422)) return { data: null };
              throw e;
            }).then(function (r) {
              var sha = (r && r.data && !Array.isArray(r.data)) ? r.data.sha : null;
              existed = !!sha;
              /* 2) 原生流式直传，文件内容**不回前端**。
               *
               * 以前是 readFileBase64 把整个文件编成 Base64 拿回 JS 再拼 JSON：
               * 25MB 文件就是 33MB 字符串，evaluateJavascript 与拼接的每一步
               * 都在撑内存 —— 中低端机「一上传就闪退」的真身就是它。
               *
               * 现在原生把 head + 文件(边读边编 Base64) + tail 拼成流直接
               * PUT 出去，内存占用与文件大小无关。 */
              var url = 'https://api.github.com/repos/' + repo.full_name +
                '/contents/' + encodePath(path);
              var head = '{"message":' + JSON.stringify(msg) + ',"content":"';
              var tail = '","branch":' + JSON.stringify(branch) +
                (sha ? ',"sha":' + JSON.stringify(sha) : '') + '}';
              var hdr = {
                'Authorization': 'Bearer ' + window.Session.token,
                'Accept': 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28',
                'Content-Type': 'application/json'
              };
              /* 单文件也重试，规则同文件夹：网络抖一下重试就成了，
                 权限 / 内容问题重试一万次结果一样，别浪费配额。 */
              var tries = 0;
              function putOnce() {
                tries++;
                return waitRate().then(function () {
                  return window.Native.uploadMultipartB64(url, file.uri, hdr, head, tail);
                }).then(function (res) {
                  noteRate(res && res.headers);
                  // _cb 的回执是 {status, body} —— 4xx/5xx 在这里转成失败，
                  // 让后面的 .catch 统一给提示（GitHub 的报错正文就在 body 里）
                  if (res && res.status >= 400) {
                    var pe2 = parseApiError(res.status, res.body);
                    var e2 = new Error(pe2.reason);
                    e2.reason = pe2.reason;
                    e2.blocked = pe2.blocked;
                    e2.status = res.status;
                    e2.transient = pe2.blocked ? false : isTransient(res.status, res.headers);
                    throw e2;
                  }
                  return res;
                });
              }
              function putLoop() {
                return putOnce().catch(function (e) {
                  if (!e || !e.transient || tries >= MAX_BLOB_TRY) throw e;
                  var d = 2000 * Math.pow(2, tries - 1) + Math.random() * 800;
                  return new Promise(function (r) { setTimeout(r, d); }).then(putLoop);
                });
              }
              return putLoop();
            }).then(function () {
              UI.loading(false);
              hideProg();
              UI.closeSheet();
              UI.toast(existed ? window.I18n.t("文件已更新") : window.I18n.t("文件已上传"));
              try { window.App.cacheDel('repo_' + repo.full_name); } catch (e) {
    }
              window.Router.go('/' + repo.full_name + '/tree/' + encodeURIComponent(branch) +
                (dir ? '/' + encodePath(dir) : ''));
              window.Router.reload();
            }).catch(function (e) {
              UI.loading(false);
              hideProg();
              unlock();
              if (e && e.blocked) {
                /* 单文件也可能被 push protection 拦（内容里有 token），
                   处置办法和批量被拦完全一样，走同一个弹层 */
                showUploadFail(uploadFailSummary([{ item: { path: path }, error: e }]));
                return;
              }
              UI.toast(window.I18n.t('上传失败：') + (e.status === 422 ? window.I18n.t("无写入权限或内容不合法") : e.message));
            });
        };
      }
    });
  }
  window.uploadFile = uploadFile;

  /* ============ 提交 / 贡献者 / 分支 ============ */
  /* ============================================================
   * 提交记录的两种「反做」：撤销（Revert）与回滚（Reset）
   *
   *  - 撤销提交：保留历史，在分支顶端**新增一个反向提交**，把所选提交的
   *    改动原样抵消。相当于 `git revert <sha>`。
   *  - 回滚提交：把分支指针**直接移回**该提交，丢弃它之后的提交。
   *    相当于 `git reset --hard <sha>`，会改写历史、不可恢复。
   *
   * ⚠️ GitHub 的 REST 没有现成的 revert 接口（GraphQL 那个 revertPullRequest
   * 只对「已合并的 PR」有效），撤销只能自己用 Git Data API 拼：
   *   1. 读目标提交 → 它改了哪些文件、父提交是谁；
   *   2. 读父提交的完整文件树 → 这些文件当时的 blob sha（只搬 sha，不下载内容，
   *      二进制文件同样成立）；
   *   3. 以当前分支顶端为 base_tree，把这些文件覆盖回父提交里的版本
   *      （新增的文件则 sha 置 null 删掉）；
   *   4. 建 tree → 建 commit（parent = 分支顶端）→ 更新 ref。
   * 这样即使被撤销的提交之后又有别的提交，反向提交也能正确地叠在最上面。
   * ============================================================ */

  /** 单个提交能拿回的改动文件上限（GitHub 的 /commits/{sha} 限制） */
  var FILE_CAP = 300;

  /** 分支名可能带斜杠（feature/x），逐段编码后再拼进 git ref 路径 */
  function encRef(ref) {
    return String(ref || '').split('/').map(encodeURIComponent).join('/');
  }

  /** 读某个分支当前指向的提交 sha */
  function refHeadSha(full, branch) {
    return window.API.get('/repos/' + full + '/git/ref/heads/' + encRef(branch))
      .then(function (r) { return r.data.object.sha; });
  }

  /** 读某个提交对应的 tree sha */
  function commitTreeSha(full, sha) {
    return window.API.get('/repos/' + full + '/git/commits/' + sha)
      .then(function (r) { return r.data.tree.sha; });
  }

  /** 把 Git 接口的报错翻成人话 */
  function commitOpError(e) {
    if (e && e.status === 403) return window.I18n.t("没有权限（需要写权限，或对应分支受保护）");
    if (e && e.status === 404) return window.I18n.t("目标分支不存在（当前 ref 可能是个标签）");
    if (e && e.status === 409) return window.I18n.t("分支已被改动，请刷新后重试");
    if (e && e.status === 422) return (e.message || window.I18n.t("分支受保护或参数被拒绝"));
    return (e && e.message) || window.I18n.t('操作失败');
  }

  /**
   * 撤销：在 branch 顶端新建一个「反向提交」，抵消 sha 这个提交的改动。
   * 全程只引用 blob 的 sha，不下载文件内容。
   */
  function revertCommit(repo, branch, sha) {
    var full = repo.full_name;
    var files, parentSha, title;
    return window.API.get('/repos/' + full + '/commits/' + sha).then(function (r) {
      var c = r.data;
      if (!c) throw new Error(window.I18n.t("读取提交失败"));
      if (!c.parents || !c.parents.length) throw new Error(window.I18n.t("这是根提交，没有可回退的父提交"));
      if (c.parents.length > 1) throw new Error(window.I18n.t("这是合并提交，请到网页端撤销"));
      parentSha = c.parents[0].sha;
      title = c.commit && c.commit.message ? String(c.commit.message).split('\n')[0] : String(sha).substring(0, 7);
      files = c.files || [];
      if (!files.length) throw new Error(window.I18n.t("该提交没有文件改动，无需撤销"));
      /* GitHub 对单个提交只吐前 300 个改动文件，而且不像 /compare 那样给
         truncated 标记 —— 超限时 files 被悄悄砍掉一截，下面的 entries 就只覆盖
         前面这几百个，反向提交会**少还原一部分还不报错**，用户以为成功了。
         宁可拒做让人去网页端，也不能静默交出一个半成品反向提交。 */
      if (files.length >= FILE_CAP) {
        throw new Error(window.I18n.t("该提交改动的文件过多（已达接口单次上限），请到网页端撤销才可靠"));
      }
      /* 先由父提交解析出它的 tree sha，再取整棵树 —— /git/trees 端点对「提交 sha」
         的支持不明确，先转一次最稳。 */
      return commitTreeSha(full, parentSha).then(function (pt) {
        return window.API.get('/repos/' + full + '/git/trees/' + pt, { recursive: 1 });
      });
    }).then(function (tr) {
      var t = tr.data || {};
      if (t.truncated) throw new Error(window.I18n.t("仓库文件过多，文件树被截断，请到网页端撤销"));
      var blobOf = {}, modeOf = {};
      /* mode 必须从父提交那棵树里一起带出来，不能一律写 100644：
         除了普通文件，Git tree 里还有可执行文件 100755、符号链接 120000、
         子模块 160000。写死了会把 build.sh 的可执行位弄丢，也会把符号链接
         还原成「内容是目标路径文本」的普通文件 —— 都不是原来那个东西了。 */
      (t.tree || []).forEach(function (e) {
        if (e.type === 'blob') { blobOf[e.path] = e.sha; modeOf[e.path] = e.mode; }
      });

      var entries = [];
      files.forEach(function (f) {
        var path = f.filename;
        if (f.status === 'added') {
          // 反向：这个文件是那次提交新增的 → 删掉
          entries.push({ path: path, mode: '100644', type: 'blob', sha: null });
        } else if (f.status === 'renamed') {
          // 反向：删掉改名后的新路径，恢复旧路径
          entries.push({ path: path, mode: '100644', type: 'blob', sha: null });
          var old = f.previous_filename || path;
          if (!blobOf[old]) throw new Error(window.I18n.t("找不到文件在上一版中的内容，请到网页端撤销"));
          entries.push({ path: old, mode: modeOf[old] || '100644', type: 'blob', sha: blobOf[old] });
        } else {
          // modified / changed / removed 都还原到父提交里的那一版
          if (!blobOf[path]) throw new Error(window.I18n.t("找不到文件在上一版中的内容，请到网页端撤销"));
          entries.push({ path: path, mode: modeOf[path] || '100644', type: 'blob', sha: blobOf[path] });
        }
      });

      return refHeadSha(full, branch).then(function (headSha) {
        return commitTreeSha(full, headSha).then(function (headTree) {
          return window.API.post('/repos/' + full + '/git/trees', { base_tree: headTree, tree: entries })
            .then(function (nt) {
              return window.API.post('/repos/' + full + '/git/commits', {
                message: 'Revert "' + title + '"',
                tree: nt.data.sha,
                parents: [headSha]
              });
            });
        });
      }).then(function (nc) {
        return window.API.patch('/repos/' + full + '/git/refs/heads/' + encRef(branch), { sha: nc.data.sha });
      });
    });
  }

  /** 回滚：把 branch 的指针直接重置到 sha（force，会改写历史） */
  function rollbackCommit(repo, branch, sha) {
    var full = repo.full_name;
    return window.API.patch('/repos/' + full + '/git/refs/heads/' + encRef(branch), { sha: sha, force: true });
  }

  /**
   * 谁能做「回滚」这种破坏性操作。
   *
   * 回滚等于 force push —— 它会把这个分支指针直接挪回某个提交，之后那串提交
   * 就从分支历史上消失了，App 里也没有任何办法找回。所以它的门槛要比普通的
   * 「能写代码」更高：canPush 只表示有 Write（能推分支、能合并 PR），
   * 那还不够格抹掉别人的提交历史。
   *
   * 认三类人：仓库所有者本人、Admin、Maintain。
   */
  function canForcePush(repo) {
    if (!window.Session.user) return false;
    var p = repo.permissions || {};
    var owner = repo.owner || {};
    return !!(p.admin || p.maintain || (!!owner.login && owner.login === window.Session.user.login));
  }

  /** 单条提交的操作菜单（列表行尾 ⋮ 触发） */
  function openCommitMenu(repo, branch, sha, reload) {
    var short = String(sha).substring(0, 7);
    var mayRollback = canForcePush(repo);
    UI.menu(window.I18n.t('提交 ') + short, [
      { icon: 'history', label: window.I18n.t('撤销提交'), value: window.I18n.t("新建反向提交"), key: 'revert' },
      {
        icon: 'sync', label: window.I18n.t("回滚提交"), key: 'rollback',
        // 不够格就置灰并写明缺什么，而不是把这个入口悄悄藏掉
        value: mayRollback ? window.I18n.t("分支重置到此") : window.I18n.t("需要 Admin / Maintain"),
        disabled: !mayRollback
      }
    ]).then(function (k) {
      if (k === 'revert') doRevert(repo, branch, sha, reload);
      else if (k === 'rollback') doRollback(repo, branch, sha, reload);
    });
  }

  function doRevert(repo, branch, sha, reload) {
    var short = String(sha).substring(0, 7);
    UI.confirm(window.I18n.t('撤销提交'),
      window.I18n.t("将在分支 ") + branch + window.I18n.t(" 上新建一个反向提交，把 ") + short + window.I18n.t(" 的改动抵消掉，原提交仍保留在历史里。若同一文件之后又被改过，会按该提交的上一版覆盖，请留意。"),
      window.I18n.t('撤销'), true).then(function (ok) {
      if (!ok) return;
      UI.loading(true);
      return revertCommit(repo, branch, sha).then(function () {
        UI.loading(false);
        window.API.clearCache();
        UI.toastOk(window.I18n.t("已创建反向提交"));
        if (reload) reload();
      });
    }).catch(function (e) {
      UI.loading(false);
      UI.toast(window.I18n.t('撤销失败：') + commitOpError(e));
    });
  }

  function doRollback(repo, branch, sha, reload) {
    /* 菜单那层已经置灰了，这里再问一次 —— 这个入口将来可能被别的地方调用，
       而 force push 是不可逆的，纵深多一道闸值得。 */
    if (!canForcePush(repo)) {
      UI.toast(window.I18n.t("回滚需要 Admin / Maintain 权限（它会改写分支历史）"));
      return;
    }
    var short = String(sha).substring(0, 7);
    UI.confirm(window.I18n.t("回滚分支"),
      window.I18n.t("将把分支 ") + branch + window.I18n.t(" 直接重置到 ") + short + window.I18n.t("，它之后的提交会从该分支上消失。这会改写历史、无法从 App 里恢复，请确认这些提交已不需要。"),
      window.I18n.t("回滚"), true).then(function (ok) {
      if (!ok) return;
      UI.loading(true);
      return rollbackCommit(repo, branch, sha).then(function () {
        UI.loading(false);
        window.API.clearCache();
        UI.toastOk(window.I18n.t("分支已回滚到 ") + short);
        if (reload) reload();
      });
    }).catch(function (e) {
      UI.loading(false);
      UI.toast(window.I18n.t("回滚失败：") + commitOpError(e));
    });
  }

  function tabCommits(repo, ctx, box) {
    var ref = ctx.query.ref || repo.default_branch;
    var canWrite = canPush(repo);
    box.innerHTML = '<div id="clist">' + UI.skeleton(5) + '</div>';

    function paint(bypass) {
      return window.API.get('/repos/' + repo.full_name + '/commits', { sha: ref, per_page: 40 },
        { cache: bypass ? 0 : 30000 }).then(function (r) {
        var list = r.data || [];
        var b = UI.$('#clist', box); if (!b) return;
        if (!list.length) { b.innerHTML = UI.empty('git-commit', window.I18n.t('暂无提交'), ''); return; }
        b.innerHTML = '<div class="list">' + list.map(function (c) {
          var au = c.author && c.author.login;
          var sha = c.sha;
          return '<button class="list-row" data-go="/' + U.esc(repo.full_name) + '/commit/' + sha + '">' +
            (c.author && c.author.avatar_url ? UI.avatar(au, c.author.avatar_url, 24) : '') +
            '<span class="row-main"><span class="row-title">' + U.esc((c.commit.message || '').split('\n')[0]) + '</span>' +
            '<span class="row-desc">' + U.esc(c.commit.author ? c.commit.author.name : '') + ' · ' + U.timeAgo(c.commit.author ? c.commit.author.date : '') + '</span></span>' +
            '<span class="row-side"><span class="mono tiny">' + U.esc(sha.substring(0, 7)) + '</span>' +
            (canWrite ? '<span class="icon-btn" data-cmenu="' + U.esc(sha) + '" role="button" aria-label="' + U.esc(window.I18n.t('更多操作')) + '">' + window.icon('kebab-horizontal', 16) + '</span>' : '') +
            '</span></button>';
        }).join('') + '</div>';

        /* 行尾的 ⋮ 必须自己处理点击：全局 data-go 委托跑在**捕获阶段**，
           冒泡阶段再 stopPropagation 已经晚了 —— 点 ⋮ 会先被它带进提交详情。
           按 App 里的约定给每一行单独绑 onclick 并置 __bound：全局委托见到
           __bound 会跳过，于是由这里决定「点整行进详情 / 点 ⋮ 开操作菜单」。 */
        UI.$$('.list-row', b).forEach(function (row) {
          var dest = row.getAttribute('data-go');
          row.__bound = true;
          row.onclick = function (e) {
            var el = e.target;
            var hit = el && el.closest ? el.closest('[data-cmenu]') : null;
            e.preventDefault();
            if (hit) openCommitMenu(repo, ref, hit.getAttribute('data-cmenu'), function () { paint(true); });
            else if (dest) window.Router.go(dest);
          };
        });
        window.bindRepoCards(b);

        /* 首行 = 当前 ref 的 HEAD。只对这**一个**提交问状态：
           /commits/{ref}/status 一次就够，逐行问等于 40 个请求、直接把额度打满。 */
        var firstRow = b.querySelector('.list-row');
        if (firstRow && window.RepoTools) {
          window.RepoTools.headBadge(repo, ref).then(function (html) {
            if (!html) return;
            var main = firstRow.querySelector('.row-main');
            if (main) main.insertAdjacentHTML('beforeend', html);
          });
        }
      }).catch(function (e) { var b = UI.$('#clist', box); if (b) b.innerHTML = UI.errorBox(e); });
    }
    return paint(false);
  }

  function tabContributors(repo, ctx, box) {
    box.innerHTML = '<div id="colist">' + UI.skeleton(5) + '</div>';
    return window.API.get('/repos/' + repo.full_name + '/contributors', { per_page: 100 }, { cache: 300000 }).then(function (r) {
      var list = r.data || [];
      var b = UI.$('#colist', box); if (!b) return;
      if (!list.length) { b.innerHTML = UI.empty('people', window.I18n.t("暂无贡献者数据"), ''); return; }
      var max = list[0].contributions || 1;
      b.innerHTML = '<div class="list">' + list.map(function (c) {
        return '<button class="list-row" data-go="/' + U.esc(c.login) + '">' +
          UI.avatar(c.login, c.avatar_url, 32) +
          '<span class="row-main"><span class="row-title">' + U.esc(c.login) + '</span>' +
          '<span class="skel" style="height:5px;border-radius:3px;margin-top:6px;width:' + Math.max(6, (c.contributions / max * 100)) + '%"></span></span>' +
          '<span class="row-side tiny">' + U.num(c.contributions) + window.I18n.t(' 次提交</span></button>');
      }).join('') + '</div>';
      window.bindRepoCards(b);
    }).catch(function (e) { UI.$('#colist', box).innerHTML = UI.errorBox(e); });
  }

  function tabRefs(repo, ctx, box, kind) {
    var label = kind === 'tags' ? window.I18n.t('标签') : window.I18n.t('分支');
    /* 「管理」入口：新建 / 删除分支与标签都走 Git Data refs，
       和「重命名 / 移动文件」用的是同一套接口，不产生额外的提交历史。 */
    var manageBtn = '<div style="padding:12px 12px 0">' +
      '<button class="btn block" id="refman">' + window.icon('gear', 15) +
      ' ' + window.I18n.t('管理') + label + '</button></div>';

    box.innerHTML = '<div id="blist">' + UI.skeleton(5) + '</div>' + manageBtn;
    var mb = UI.$('#refman', box);
    if (mb) mb.onclick = function () {
      if (window.RepoTools) window.RepoTools.refsManage(repo);
    };

    return window.API.get('/repos/' + repo.full_name + '/' + kind, { per_page: 100 }, { cache: 60000 }).then(function (r) {
      var list = r.data || [];
      var b = UI.$('#blist', box); if (!b) return;
      if (!list.length) { b.innerHTML = UI.empty(kind === 'tags' ? 'tag' : 'git-branch', window.I18n.t('暂无') + label, ''); return; }
      b.innerHTML = '<div class="list">' + list.map(function (x) {
        var name = x.name;
        var isDefault = name === repo.default_branch;
        return '<button class="list-row" data-go="' + U.esc(refUrl(repo, 'tree', '', name)) + '">' +
          '<span style="color:var(--fg-muted)">' + window.icon(kind === 'tags' ? 'tag' : 'git-branch', 16) + '</span>' +
          '<span class="row-main"><span class="row-title mono">' + U.esc(name) + '</span>' +
          (x.commit ? '<span class="row-desc mono">' + U.esc((x.commit.sha || '').substring(0, 7)) + '</span>' : '') + '</span>' +
          (isDefault ? window.I18n.t('<span class="chip">默认</span>') : '') +
          (x.protected ? '<span class="chip">' + window.icon('shield', 12) + window.I18n.t('受保护</span>') : '') + '</button>';
      }).join('') + '</div>';
      window.bindRepoCards(b);
    }).catch(function (e) { UI.$('#blist', box).innerHTML = UI.errorBox(e); });
  }

  function tabPeople(repo, ctx, box, ep, title) {
    box.innerHTML = '<div id="pelist">' + UI.skeleton(5) + '</div>';
    return window.API.get('/repos/' + repo.full_name + '/' + ep, { per_page: 100 }, { cache: 60000 }).then(function (r) {
      var list = r.data || [];
      var b = UI.$('#pelist', box); if (!b) return;
      if (!list.length) { b.innerHTML = UI.empty('people', window.I18n.t('暂无') + title, ''); return; }
      b.innerHTML = '<div class="list">' + list.map(function (u) {
        return '<button class="list-row" data-go="/' + U.esc(u.login) + '">' + UI.avatar(u.login, u.avatar_url, 32) +
          '<span class="row-main"><span class="row-title">' + U.esc(u.login) + '</span>' +
          (u.name ? '<span class="row-desc">' + U.esc(u.name) + '</span>' : '') + '</span></button>';
      }).join('') + '</div>';
      window.bindRepoCards(b);
    }).catch(function (e) { UI.$('#pelist', box).innerHTML = UI.errorBox(e); });
  }

  function tabForks(repo, ctx, box) {
    box.innerHTML = '<div id="flist">' + UI.skeleton(4) + '</div>';
    return window.API.get('/repos/' + repo.full_name + '/forks', { per_page: 50, sort: 'stargazers' }, { cache: 60000 }).then(function (r) {
      var list = r.data || [];
      var b = UI.$('#flist', box); if (!b) return;
      if (!list.length) { b.innerHTML = UI.empty('repo-forked', window.I18n.t("暂无 fork"), ''); return; }
      b.innerHTML = '<div class="list">' + list.map(function (f) {
        return '<button class="list-row" data-go="/' + U.esc(f.full_name) + '">' + UI.avatar(f.owner.login, f.owner.avatar_url, 32) +
          '<span class="row-main"><span class="row-title">' + U.esc(f.full_name) + '</span>' +
          (f.description ? '<span class="row-desc">' + U.esc(f.description) + '</span>' : '') +
          '<span class="row-meta"><span>' + window.icon('star', 12) + U.num(f.stargazers_count) + '</span></span></span></button>';
      }).join('') + '</div>';
      window.bindRepoCards(b);
    }).catch(function (e) { UI.$('#flist', box).innerHTML = UI.errorBox(e); });
  }

  /* ============================================================
   * 里程碑（Milestones）
   *
   * 原来 App 只会在议题详情里把所属的里程碑名显示成一个 chip —— 想知道
   * 「这一版还剩多少没做」就得回网页端。这里补齐三件事：看进度、新建、
   * 把挂在它下面的议题逐条勾掉。
   * GitHub 没给「完成某个议题」这种语义的接口，「勾掉」实际就是把它关闭，
   * 所以下面走的是改 issue 的 state。
   * ============================================================ */
  function msStat(m) {
    var closed = m.closed_issues || 0;
    var open = m.open_issues || 0;
    var total = closed + open;
    return { closed: closed, open: open, total: total, pct: total ? Math.round(closed * 100 / total) : 0 };
  }

  /** 到期日那一行；open 且已过期要显式染红，否则一堆 milestone 里看不出来是哪条卡住了 */
  function msDueHtml(m) {
    if (!m.due_on) return '';
    var d = Date.parse(m.due_on);
    if (isNaN(d)) return '';
    var days = Math.round((d - Date.now()) / 86400000);
    var over = m.state === 'open' && days < 0;
    var txt = over ? window.tf('已逾期 {n} 天', { n: Math.abs(days) })
      : days === 0 ? window.I18n.t("今天到期")
        : days < 0 ? U.timeAgo(m.due_on)
          : window.tf('还剩 {n} 天', { n: days });
    return '<span class="' + (over ? 'due-over' : '') + '">' + window.icon('calendar', 12) +
      U.esc(m.due_on) + ' · ' + U.esc(txt) + '</span>';
  }

  function loadMilestones(repo, state) {
    return window.API.get('/repos/' + repo.full_name + '/milestones',
      { state: state, per_page: 100, sort: 'due_date', direction: 'asc' }, { cache: 30000 });
  }

  function tabMilestones(repo, ctx, box) {
    var state = ctx.query.ms || 'open';
    var canEdit = window.Session.isLogin && canPush(repo);
    box.innerHTML = '<div style="padding:10px 12px">' +
      UI.seg('msseg', [{ key: 'all', label: window.I18n.t('全部') }, { key: 'open', label: window.I18n.t('进行中') }, { key: 'closed', label: window.I18n.t('已结束') }], state) +
      '</div><div id="msl">' + UI.skeleton(4) + '</div>';
    UI.$$('#msseg button', box).forEach(function (b) {
      b.onclick = function () { window.Router.go('/' + repo.full_name + '/milestones?ms=' + b.getAttribute('data-v')); };
    });

    if (canEdit) {
      var newWrap = document.createElement('div');
      newWrap.style.cssText = 'padding:4px 12px 12px';
      newWrap.innerHTML = '<button class="btn block" id="ms-new">' + window.icon('plus', 14) + window.I18n.t(' 新建里程碑</button>');
      box.appendChild(newWrap);
      UI.$('#ms-new', box).onclick = function () { newMilestone(repo); };
    }

    loadMilestones(repo, state).then(function (r) {
      var list = r.data || [];
      var b = UI.$('#msl', box); if (!b) return;
      if (!list.length) {
        b.innerHTML = UI.empty('milestone', window.I18n.t("没有里程碑"), window.I18n.t("里程碑用来给一批议题定同一个交付节点"));
        return;
      }
      b.innerHTML = '<div class="card">' + list.map(function (m) {
        var p = msStat(m);
        return '<div class="ms-row" data-ms="' + m.number + '">' +
          '<div class="ms-top"><b>' + U.esc(m.title) + '</b>' +
          '<span class="chip">' + (m.state === 'open' ? window.I18n.t('进行中') : window.I18n.t('已结束')) + '</span></div>' +
          (m.description ? '<div class="ms-desc">' + U.esc(m.description) + '</div>' : '') +
          '<div class="ms-bar"><i style="width:' + p.pct + '%"></i></div>' +
          '<div class="ms-meta"><span>' + p.pct + window.I18n.t('% 完成</span>') +
          '<span>' + p.closed + window.I18n.t(' 已完成 · ') + p.open + window.I18n.t(" 待处理</span>") +
          msDueHtml(m) + '</div></div>';
      }).join('') + '</div>';
      UI.$$('.ms-row', b).forEach(function (row) {
        row.onclick = function () { milestoneDetail(repo, +row.getAttribute('data-ms')); };
      });
    }).catch(function (e) {
      var x = UI.$('#msl', box); if (x) x.innerHTML = UI.errorBox(e);
    });
  }

  /** 单个里程碑：把挂在它下面的议题列出来，逐条勾掉 */
  function milestoneDetail(repo, num) {
    var root = document.getElementById('sheet-root');
    UI.loading(true);
    Promise.all([
      window.API.get('/repos/' + repo.full_name + '/milestones/' + num, null, { cache: 0 }),
      window.API.get('/repos/' + repo.full_name + '/issues',
        { milestone: num, state: 'all', per_page: 100 }, { cache: 0 })
    ]).then(function (rs) {
      UI.loading(false);
      var m = rs[0].data;
      var items = rs[1].data || [];
      var done = [], todo = [];
      items.forEach(function (i) { (i.state === 'closed' ? done : todo).push(i); });
      var canEdit = window.Session.isLogin && canPush(repo);

      var row = function (i) {
        var isPR = !!i.pull_request;
        return '<div class="ms-item' + (i.state === 'closed' ? ' done' : '') + '" data-n="' + i.number + '">' +
          '<span class="ms-ck">' + window.icon(i.state === 'closed' ? 'check-circle-fill' : 'circle', 18) + '</span>' +
          '<span class="row-main"><span class="row-title tiny">#' + i.number + ' ' + U.esc(i.title) + '</span>' +
          '<span class="row-meta">' + (isPR ? window.I18n.t('拉取请求') : window.I18n.t('议题')) +
          (i.assignee ? ' · ' + U.esc(i.assignee.login) : '') + '</span></span></div>';
      };

      var body =
        '<div class="ms-detail-head">' +
        '<div class="bar"><span class="ms-bar wide"><i style="width:' + msStat(m).pct + '%"></i></span>' +
        '<b>' + msStat(m).pct + '%</b></div>' +
        '<div class="ms-meta">' + msStat(m).closed + window.I18n.t(' 已完成 · ') + msStat(m).open + window.I18n.t(' 待处理') +
        (m.due_on ? window.I18n.t(" · 截止 ") + U.esc(m.due_on) : '') + '</div>' +
        (m.description ? '<div class="ms-desc">' + U.esc(m.description) + '</div>' : '') +
        '</div>' +
        '<div class="section-title">' + window.icon('issue-opened', 14) + window.I18n.t(' 待处理（') + todo.length + '）</div>' +
        (todo.length ? '<div class="list">' + todo.map(row).join('') + '</div>'
          : window.I18n.t('<div class="muted tiny" style="padding:8px 12px">全部勾完了。</div>')) +
        '<div class="section-title">' + window.icon('issue-closed', 14) + window.I18n.t(' 已完成（') + done.length + '）</div>' +
        (done.length ? '<div class="list">' + done.map(row).join('') + '</div>'
          : window.I18n.t('<div class="muted tiny" style="padding:8px 12px">还没有。</div>')) +
        '<div class="muted tiny" style="padding:12px">' +
        (canEdit ? window.I18n.t("点一条议题就把它关闭 / 重新打开 —— GitHub 没有单独的「完成」语义，勾掉就是关闭。") +
          (items.some(function (i) { return i.pull_request; }) ? window.I18n.t("列表里的拉取请求也是同理，不会被真的合并。") : '')
          : window.I18n.t("没有写权限，只能看进度。")) + '</div>';

      UI.sheet({
        title: U.esc(m.title), full: true, body: body,
        foot: UI.sheetFoot({ cancel: window.I18n.t('关闭'),
          extra: canEdit ? '<button class="btn" data-more>' + window.icon('kebab-horizontal', 13) + '</button>' : '' }),
        onMount: function () {
          root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
          var mb = root.querySelector('[data-more]');
          if (mb) mb.onclick = function () {
            UI.menu(window.I18n.t("里程碑操作"), [
              { icon: 'pencil', label: window.I18n.t('编辑'), key: 'edit' },
              { icon: m.state === 'open' ? 'issue-closed' : 'issue-opened', label: m.state === 'open' ? window.I18n.t("结束里程碑") : window.I18n.t('重新打开'), key: 'state' },
              { icon: 'trash', label: window.I18n.t('删除'), key: 'del' }
            ]).then(function (k) {
              if (!k) return;
              if (k === 'state') return msToggleState(repo, m);
              if (k === 'del') return msDelete(repo, m);
              /* 编辑器要把详情页整个换掉，先收起当前这层，否则两层 sheet 叠在一起 */
              UI.closeSheet();
              newMilestone(repo, m);
            });
          };
          if (!canEdit) return;
          UI.$$('.ms-item', root).forEach(function (el) {
            el.onclick = function () {
              var n = +el.getAttribute('data-n');
              var wasOpen = el.className.indexOf('done') < 0;
              UI.loading(true);
              window.API.patch('/repos/' + repo.full_name + '/issues/' + n,
                { state: wasOpen ? 'closed' : 'open' })
                .then(function () {
                  UI.loading(false);
                  UI.closeSheet();
                  UI.toast(wasOpen ? '#' + n + window.I18n.t(" 已完成") : '#' + n + window.I18n.t(" 已重新打开"));
                  milestoneDetail(repo, num);   // 重开面板，勾选立刻反映到进度条
                })
                .catch(function (e) {
                  UI.loading(false);
                  UI.toast(window.I18n.t('操作失败：') + e.message);
                });
            };
          });
        },
        onClose: function () { window.Router.reload(); }
      });
    }).catch(function (e) {
      UI.loading(false);
      UI.toast(window.I18n.t("读取里程碑失败：") + e.message);
    });
  }

  function newMilestone(repo, edit) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    if (!canPush(repo)) return UI.toast(window.I18n.t('没有该仓库的写入权限'));
    var root = document.getElementById('sheet-root');
    var isNew = !edit;
    var due = isNew || !edit.due_on ? '' : String(edit.due_on).substring(0, 10);

    UI.sheet({
      title: isNew ? window.I18n.t("新建里程碑") : window.I18n.t("编辑里程碑"),
      body: window.I18n.t('<div class="field"><label>标题 <span style="color:var(--danger)">*</span></label>') +
        UI.input({ id: 'ms-t', value: edit ? edit.title : '', placeholder: window.I18n.t('例如 v1.2.0') }) + '</div>' +
        window.I18n.t('<div class="field"><label>截止日期</label>') +
        UI.input({ id: 'ms-d', type: 'date', value: due }) +
        window.I18n.t('<div class="hint">Github 的时间按 UTC 计；留空表示不设期限。</div></div>') +
        window.I18n.t('<div class="field"><label>说明</label>') +
        '<textarea class="textarea" id="ms-b" style="min-height:100px" placeholder="' + window.I18n.t("这一版要做什么") + '">' +
        U.esc(edit ? (edit.description || '') : '') + '</textarea></div>',
      foot: UI.sheetFoot({ ok: isNew ? window.I18n.t('创建') : window.I18n.t('保存') }),
      onMount: function () {
        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        root.querySelector('[data-yes]').onclick = function () {
          var t = root.querySelector('#ms-t').value.trim();
          if (!t) return UI.toast(window.I18n.t("请填标题"));
          var d = root.querySelector('#ms-d').value;
          var payload = {
            title: t,
            description: root.querySelector('#ms-b').value.trim(),
            due_on: d ? d + 'T00:00:00Z' : null
          };
          if (isNew) payload.state = 'open';
          UI.loading(true);
          var call = isNew
            ? window.API.post('/repos/' + repo.full_name + '/milestones', payload)
            : window.API.patch('/repos/' + repo.full_name + '/milestones/' + edit.number, payload);
          call.then(function () {
            UI.loading(false); UI.closeSheet();
            UI.toast(isNew ? window.I18n.t("里程碑已创建") : window.I18n.t('已保存'));
            window.Router.reload();
          }).catch(function (e) {
            UI.loading(false);
            UI.toast((isNew ? window.I18n.t('创建失败：') : window.I18n.t('保存失败：')) + (e.status === 422 ? window.I18n.t("标题可能重复") : e.message));
          });
        };
      }
    });
  }

  function msToggleState(repo, m) {
    var next = m.state === 'open' ? 'closed' : 'open';
    UI.loading(true);
    window.API.patch('/repos/' + repo.full_name + '/milestones/' + m.number, { state: next })
      .then(function () {
        UI.loading(false); UI.closeSheet();
        UI.toast(next === 'closed' ? window.I18n.t("里程碑已结束") : window.I18n.t('已重新打开'));
        window.Router.reload();
      })
      .catch(function (e) { UI.loading(false); UI.toast(window.I18n.t('操作失败：') + e.message); });
  }

  function msDelete(repo, m) {
    UI.confirm(window.I18n.t("删除里程碑？"),
      '「' + m.title + window.I18n.t("」会被删除，挂在它下面的议题不会被删，只是失去归属。"),
      window.I18n.t('删除'), true).then(function (ok) {
      if (!ok) return;
      UI.loading(true);
      window.API.del('/repos/' + repo.full_name + '/milestones/' + m.number)
        .then(function () {
          UI.loading(false); UI.closeSheet(); UI.toast(window.I18n.t('已删除'));
          window.Router.reload();
        })
        .catch(function (e) { UI.loading(false); UI.toast(window.I18n.t('删除失败：') + e.message); });
    });
  }

  /* ============ 仓库设置（可编辑，对标官网 Settings） ============ */
  function tabSettings(repo, ctx, box) {
    var canEdit = !!(window.Session.user && repo.owner &&
      window.Session.user.login === repo.owner.login);

    box.innerHTML =
      (canEdit ? '' :
        '<div class="card" style="padding:12px 14px"><div class="muted tiny">' +
        window.I18n.t("你不是该仓库的所有者，只能查看设置信息。</div></div>")) +

      /* ---- 基础信息（可编辑） ---- */
      '<div class="set-group-title">' + window.I18n.t('基础信息') + '</div>' +
      '<div class="card" style="padding:14px">' +
      '<div class="field"><label>' + window.I18n.t('仓库名称') + '</label>' +
      UI.input({ id: 's-name', value: repo.name, disabled: !canEdit }) +
      '<div class="hint">' + window.I18n.t('重命名后旧地址会自动跳转到新地址。') + '</div></div>' +
      '<div class="field"><label>' + window.I18n.t('简介') + '</label>' +
      UI.input({ id: 's-desc', value: repo.description || '', placeholder: window.I18n.t('一句话描述这个仓库'),
            disabled: !canEdit }) + '</div>' +
      '<div class="field"><label>' + window.I18n.t('网站') + '</label>' +
      UI.input({ id: 's-home', value: repo.homepage || '', placeholder: 'https://example.com',
            disabled: !canEdit }) + '</div>' +
      '<div class="field"><label>Topics</label>' +
      UI.input({ id: 's-topics', value: (repo.topics || []).join(', '),
            placeholder: window.I18n.t('用英文逗号分隔，如 android, root, kernel'), disabled: !canEdit }) +
      '<div class="hint">' + window.I18n.t('最多 20 个，只能包含小写字母、数字和连字符。') + '</div></div>' +
      (canEdit ? '<button class="btn primary block" id="s-save">' + window.icon('check', 15) + ' ' + window.I18n.t('保存修改') + '</button>' : '') +
      '</div>' +

      '<div class="section"></div>' +

      /* ---- 协作者与邀请 ---- */
      '<div class="set-group-title">' + window.I18n.t('协作者与邀请') + '</div>' +
      '<div class="card" style="padding:14px">' +
      '<div class="rowflex" style="gap:10px;align-items:flex-start">' +
      '<span style="flex:none;margin-top:2px">' + window.icon('people', 16) + '</span>' +
      '<span class="grow"><b>' + window.I18n.t('谁能动这个仓库') + '</b>' +
      '<div class="tiny muted" style="margin-top:4px;line-height:1.5">' +
      window.I18n.t("五个等级：Read / Triage / Write / Maintain / Admin。可以邀请人、改权限、移除，") +
      window.I18n.t("以及处理还没被接受的邀请。</div></span></div>") +
      '<button class="btn block mt12" id="s-collab">' + window.icon('people', 14) +
      window.I18n.t(" 管理协作者与邀请</button>") +
      '</div>' +

      '<div class="section"></div>' +

      /* ---- 可见性 ---- */
      '<div class="set-group-title">' + window.I18n.t('可见性') + '</div>' +
      '<div class="card" style="padding:14px">' +
      '<div class="rowflex" style="gap:10px;align-items:flex-start">' +
      '<span style="flex:none;margin-top:2px">' + window.icon(repo.private ? 'lock' : 'globe', 16) + '</span>' +
      '<span class="grow"><b>' + (repo.private ? window.I18n.t('私有仓库') : window.I18n.t('公开仓库')) + '</b>' +
      '<div class="tiny muted" style="margin-top:4px">' +
      (repo.private ? window.I18n.t("只有你和你选择的人可以查看。") : window.I18n.t("任何人都可以查看这个仓库。")) + '</div></span></div>' +
      (canEdit ? '<button class="btn block mt12" id="s-vis">' + window.icon('sync', 14) +
        window.I18n.t(" 改为") + (repo.private ? window.I18n.t('公开') : window.I18n.t("私有")) + '</button>' : '') +
      '</div>' +

      (canEdit ? '<div class="section"></div>' +
        '<div class="set-group-title" style="color:var(--danger)">' + window.I18n.t('危险区域') + '</div>' +
        '<div class="card" style="padding:14px">' +
        '<div class="rowflex" style="gap:10px;align-items:flex-start;padding-bottom:12px;border-bottom:1px solid var(--border-muted)">' +
        '<span class="grow"><b>' + (repo.archived ? window.I18n.t('取消归档') : window.I18n.t('归档仓库')) + '</b>' +
        '<div class="tiny muted" style="margin-top:4px">' +
        (repo.archived ? window.I18n.t("归档后仓库为只读状态，取消后可恢复写入。") : window.I18n.t("归档后仓库变为只读，任何人都无法推送。")) + '</div></span>' +
        '<button class="btn sm" style="flex:none" id="s-arch">' + (repo.archived ? window.I18n.t('取消归档') : window.I18n.t('归档')) + '</button></div>' +
        '<div class="rowflex" style="gap:10px;align-items:flex-start;padding-top:12px">' +
        '<span class="grow"><b style="color:var(--danger)">' + window.I18n.t('删除仓库') + '</b>' +
        '<div class="tiny muted" style="margin-top:4px">' + window.I18n.t('此操作不可撤销，所有代码、议题、PR 都会被永久删除。') + '</div></span>' +
        '<button class="btn sm danger" style="flex:none;border-color:var(--danger)" id="s-del">' + window.I18n.t('删除') + '</button></div>' +
        '</div>' : '') +

      '<div class="section"></div>' +

      /* ---- 只读信息 ---- */
      '<div class="set-group-title">' + window.I18n.t('仓库信息（只读）') + '</div>' +
      '<div class="set-group">' +
      setInfoRow(window.I18n.t("默认分支"), repo.default_branch || '—') +
      setInfoRow(window.I18n.t('议题'), repo.has_issues ? window.I18n.t('已启用') : window.I18n.t('已关闭')) +
      setInfoRow('Projects', repo.has_projects ? window.I18n.t('已启用') : window.I18n.t('已关闭')) +
      setInfoRow('Wiki', repo.has_wiki ? window.I18n.t('已启用') : window.I18n.t('已关闭')) +
      setInfoRow('Discussions', repo.has_discussions ? window.I18n.t('已启用') : window.I18n.t('已关闭')) +
      setInfoRow(window.I18n.t("Fork 数量"), String(repo.forks_count)) +
      setInfoRow(window.I18n.t("Star 数量"), String(repo.stargazers_count)) +
      setInfoRow(window.I18n.t("创建时间"), U.date(repo.created_at)) +
      setInfoRow(window.I18n.t('最近推送'), U.timeAgo(repo.pushed_at)) +
      '</div>' +
      '<div class="card" style="padding:12px 14px;margin-top:12px"><div class="tiny muted">' +
      window.I18n.t("议题 / Projects / Wiki / Discussions 的开关，GitHub 未开放 REST API，") +
      window.I18n.t("需要前往网页端设置。</div></div>") +
      '<div class="card" style="margin-top:12px"><button class="btn block" id="s-web">' +
      window.icon('link-external', 14) + window.I18n.t(" 在浏览器打开仓库设置</button></div>");

    // ---- 绑定 ----
    (function () {
      var X = window.RepoTools;
      if (!X) return;
      var bind = function (id, fn) {
        var b = UI.$('#' + id, box);
        if (b) b.onclick = fn;
      };
    })();

    var collabBtn = UI.$('#s-collab', box);
    if (collabBtn) collabBtn.onclick = function () {
      window.Router.go('/' + repo.full_name + '/collaborators');
    };

    UI.$('#s-web', box).onclick = function () {
      window.openWeb(repo.html_url + '/settings');
    };

    var saveBtn = UI.$('#s-save', box);
    if (saveBtn) {
      saveBtn.onclick = function () {
        var name = UI.$('#s-name', box).value.trim();
        if (!name) return UI.toast(window.I18n.t("仓库名称不能为空"));
        if (!/^[A-Za-z0-9._-]+$/.test(name)) return UI.toast(window.I18n.t('仓库名只能包含字母、数字、- _ .'));
        var topics = UI.$('#s-topics', box).value.split(',')
          .map(function (t) { return t.trim().toLowerCase(); })
          .filter(function (t) { return t; });
        if (topics.some(function (t) { return !/^[a-z0-9][a-z0-9-]*$/.test(t); })) {
          return UI.toast(window.I18n.t("Topics 只能包含小写字母、数字和连字符"));
        }
        if (topics.length > 20) return UI.toast(window.I18n.t("Topics 最多 20 个"));

        var baseFull = repo.full_name;
        UI.loading(true);

        /* 名称 / 简介 / 网站走 PATCH /repos，**topics 不能跟着一起发**。
           官方文档在 Update a repository 那一节写得很直白：
           「To edit a repository's topics, use the Replace all repository
           topics endpoint.」—— 塞进 PATCH 的 body 里不会报错，会被静默忽略，
           表现就是「点了保存、提示已保存，回到代码页 topics 还是空的」。
           所以这里分两步：先 PATCH 基础信息，成功后用 PUT /repos/{full}/topics
           整体替换 topics（body 为 {"names": [...]}，空数组表示清空）。 */
        window.API.patch('/repos/' + baseFull, {
          name: name,
          description: UI.$('#s-desc', box).value.trim() || null,
          homepage: UI.$('#s-home', box).value.trim() || null
        }).then(function (r) {
          var full = (r.data && r.data.full_name) || baseFull;
          var prev = (repo.topics || []).slice().sort().join(',');
          var next = topics.slice().sort().join(',');
          /* 没改动就别多打一次接口（也避免它把别人的并发改动覆盖掉） */
          if (prev === next) return { full: full, names: topics, topicErr: null };
          return window.API.put('/repos/' + full + '/topics', { names: topics })
            .then(function (t) {
              var got = (t && t.data && t.data.names) || topics;
              return { full: full, names: got, topicErr: null };
            }, function (e) {
              return { full: full, names: repo.topics || [], topicErr: e };
            });
        }).then(function (res) {
          UI.loading(false);
          var full = res.full;
          repo.topics = res.names;          // 本地这份先对齐，别再显示旧值

          try { window.App.invalidate('/user/repos'); } catch (e) {
          }
          try { window.App.cacheDel('repo_' + baseFull); } catch (e) {
          }
          if (full !== baseFull) { try { window.App.cacheDel('repo_' + full); } catch (e) {
          } }

          if (res.topicErr) {
            var why = res.topicErr.status === 403 || res.topicErr.status === 404
              ? window.I18n.t("没有修改 Topics 的权限")
              : (res.topicErr.status === 422
                ? window.I18n.t("Topics 不合法（最多 20 个，只能小写字母、数字、连字符）")
                : (res.topicErr.message || ''));
            UI.toast(window.I18n.t("名称与简介已保存，Topics 未保存：") + why, 3200);
          } else {
            UI.toast(full === baseFull ? window.I18n.t('已保存') : window.I18n.t('已重命名'));
          }

          if (full !== baseFull) window.Router.go('/' + full + '/settings');
          else window.Router.reload();
        }).catch(function (e) {
          UI.loading(false);
          UI.toast(window.I18n.t('保存失败：') + (e.status === 422 ? window.I18n.t("仓库名已存在或 Topics 不合法") : e.message));
        });
      };

      // 切换可见性 / 归档：先取服务端最新状态，再决定方向。
      // 直接用传入的 repo.private 判断是不行的——这个对象可能来自页面缓存，
      // 上一次切换过的结果没同步进来，就会出现「点了改为私有、弹窗却说改为公开」。
      function withFreshRepo(run) {
        // cache:0 跳过 TTL 缓存；dedupe:false 还要绕开「同一请求正在飞行中」的复用——
        // 否则刚渲染过的 GET /repos/xxx 会被原样复用，拿回来的还是旧状态。
        return window.API.get('/repos/' + repo.full_name, null, { cache: 0, dedupe: false })
          .then(function (r) {
            var fresh = r.data || repo;
            // 顺手把本地这份也同步了，页面上的按钮文案立刻跟着变
            Object.keys(fresh).forEach(function (k) { repo[k] = fresh[k]; });
            return run(fresh);
          })
          .catch(function () { return run(repo); });
      }

      UI.$('#s-vis', box).onclick = function () {
        withFreshRepo(function (cur) {
          // next 是「切换后的 private 值」：true = 要变成私有
          // 所以文案要在 next 为 true 时说「改为私有」，别再写反
          var next = !cur.private;
          UI.confirm(next ? window.I18n.t("改为私有仓库") : window.I18n.t("改为公开仓库"),
            next ? window.I18n.t("改为私有后，只有你和你选择的人可以查看。") : window.I18n.t("公开后任何人都能查看这个仓库的代码。"),
            window.I18n.t("确认修改"), next).then(function (ok) {
              if (!ok) return;
              UI.loading(true);
              window.API.patch('/repos/' + repo.full_name, { private: next }).then(function (r) {
                UI.loading(false);
                repo.private = next;                 // 本地状态立刻翻转
                if (r && r.data) Object.keys(r.data).forEach(function (k) { repo[k] = r.data[k]; });
                // 仓库对象和列表都缓存在内存里，不清掉的话刷新还会看到旧值
                try { window.API.clearCache(); } catch (e) {
    }
                try { window.App.clearPageCache(); } catch (e) {
    }
                try { window.App.invalidate('/user/repos'); } catch (e) {
    }
                try { window.App.invalidate('/search/repositories'); } catch (e) {
    }
                UI.toast(next ? window.I18n.t("已改为私有") : window.I18n.t("已改为公开"));
                window.Router.reload();
              }).catch(function (e) { UI.loading(false); UI.toast(window.I18n.t("修改失败：") + e.message); });
            });
        });
      };

      UI.$('#s-arch', box).onclick = function () {
        withFreshRepo(function (cur) {
          var next = !cur.archived;
          UI.confirm(next ? window.I18n.t('归档仓库') : window.I18n.t('取消归档'),
            next ? window.I18n.t("归档后仓库变为只读，所有人都无法推送。") : window.I18n.t("取消归档后恢复可写入状态。"),
            window.I18n.t("确认"), false).then(function (ok) {
              if (!ok) return;
              UI.loading(true);
              window.API.patch('/repos/' + repo.full_name, { archived: next }).then(function (r) {
                UI.loading(false);
                repo.archived = next;
                if (r && r.data) Object.keys(r.data).forEach(function (k) { repo[k] = r.data[k]; });
                try { window.API.clearCache(); } catch (e) {
    }
                try { window.App.clearPageCache(); } catch (e) {
    }
                UI.toast(next ? window.I18n.t("已归档") : window.I18n.t("已取消归档"));
                window.Router.reload();
              }).catch(function (e) { UI.loading(false); UI.toast(window.I18n.t('操作失败：') + e.message); });
            });
        });
      };

      UI.$('#s-del', box).onclick = function () {
        // 二次确认：要求用户手动输入仓库名，避免误删（对齐官网）
        // 注意：提示里必须明确写出「要输入的是哪个名字」，不能只放 placeholder，
        // 否则用户不知道输入什么；输入框也用明文（仓库名不是敏感信息）。
        var body =
          '<div class="field">' +
          window.I18n.t("<label>要删除的仓库</label>") +
          '<div class="del-target">' + window.icon('repo', 15) +
          '<span class="mono">' + U.esc(repo.full_name) + '</span></div></div>' +
          '<div class="field">' +
          window.I18n.t('<label>请输入仓库名称 <b class="mono">') + U.esc(repo.name) + window.I18n.t('</b> 以确认删除</label>') +
          UI.input({ id: 'del-cf', mono: 1, type: 'text', inputmode: 'text', autocomplete: 'off',
          autocapitalize: 'none', autocorrect: 'off',
          attrs: 'spellcheck="false" enterkeyhint="done"',
          placeholder: window.I18n.t('在此输入 ') + repo.name }) +
          window.I18n.t('<div class="hint">必须与仓库名称完全一致，包括大小写。删除后此仓库及其全部代码、议题、发布版本都会被永久移除，此操作不可撤销。</div>') +
          '<div class="hint" id="del-tip"></div>' +
          '</div>';
        var root = document.getElementById('sheet-root');
        UI.sheet({
          title: window.I18n.t("删除仓库"),
          body: body,
          foot: UI.sheetFoot({ ok: window.I18n.t('确认删除'), danger: 1, okDisabled: 1 }),
          onMount: function () {
            var inp = root.querySelector('#del-cf');
            var yes = root.querySelector('[data-yes]');
            setTimeout(function () { inp.focus(); }, 260);
            inp.addEventListener('input', function () {
              var match = inp.value.trim() === repo.name;
              yes.disabled = !match;
              // 实时反馈：让用户明确看到「还差什么 / 已经对了」
              inp.classList.toggle('ok', match);
              var tip = root.querySelector('#del-tip');
              if (tip) {
                tip.textContent = match ? window.I18n.t("名称一致，可以确认删除") : '';
                tip.className = match ? 'hint ok-hint' : 'hint';
              }
            });
            // 回车直接提交（名称一致时）
            inp.addEventListener('keydown', function (e) {
              if (e.key === 'Enter') { e.preventDefault(); if (!yes.disabled) yes.click(); }
            });
            root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
            yes.onclick = function () {
              UI.closeSheet();
              UI.loading(true);
              window.API.del('/repos/' + repo.full_name).then(function () {
                UI.loading(false);
                try { window.App.invalidate('/user/repos'); } catch (e) {
    }
                try { window.App.cacheDel('repo_' + repo.full_name); } catch (e) {
    }
                UI.toast(window.I18n.t("仓库已删除"));
                window.Router.go('/' + (window.Session.user ? window.Session.user.login : ''));
              }).catch(function (e) { UI.loading(false); UI.toast(window.I18n.t('删除失败：') + e.message); });
            };
          }
        });
      };
    }
  }

  function setInfoRow(k, v) {
    return '<div class="set-row static"><span class="k">' + U.esc(k) + '</span>' +
      '<span class="v">' + U.esc(v) + '</span></div>';
  }

  /* 「在浏览器打开」的唯一实现已经搬到 api.js 的 window.openWeb：
     这里不再留第二份，避免同一个链接在不同页面跳出不同行为。 */

  /* ============ 编辑器预览（样式与旧版完全一致，只保留加速） ============
   *
   * 用户要「和之前一样的预览样式」：按钮始终是「预览」，卡片就是一张纯
   * card，点一下显示、再点收起；不加 primary 态、不加「渲染中…」占位、
   * 不加「返回编辑」工具条。
   *
   * 只保留三件不改动观感却能消除卡顿的事：
   *  1. 按 data-src 缓存 —— 文本没改就只切 hidden，DOM 原样复用，不重渲染
   *  2. MD.mount 传 preview:true —— 轻量模式跳过预热 / 竞速 / 视频探测等
   *     需要等网络的动作；代码高亮、图片、可点大图等样式一律保留
   *  3. 卡片紧跟 textarea，展开后 scrollIntoView —— 结果直接出现在眼前
   */
  /* ============================================================
   * LivePreview — 预览卡与输入框实时同步
   *
   * 以前三处预览（评论 / 新建议题 / 新建 PR）只在「点预览按钮那一刻」
   * 取一次 textarea.value 渲染；之后继续打字、删字、清空，下面那张卡
   * 仍停在旧内容 —— 删掉的字不会跟着消失。
   *
   * 口径：只改同步行为，不动样式。按钮仍叫「预览」、卡片仍是纯 .card、
   * 代码高亮 / 图片原生取图 / 轻量模式全部照旧；内容没改仍复用 DOM。
   * ============================================================ */
  var LivePreview = (window.LivePreview = (function () {
    var DELAY = 160;
    function fireInput(ta) {
      try { ta.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {
     }
    }
    function mount(pv, text, repoFull, opts) {
      try {
        window.MD.mount(pv, text, Object.assign({ repo: repoFull }, opts || {}));
      } catch (e) {
    
        pv.innerHTML = '<div class="muted tiny">' + window.I18n.t('预览失败') + '</div>';
      }
      pv.setAttribute('data-src', text);
    }
    function clear(pv) {
      pv.hidden = true;
      pv.innerHTML = '';
      pv.removeAttribute('data-src');
      pv.classList.remove('md');
    }
    function refresh(pv) { if (pv && pv._lpRefresh) pv._lpRefresh(); }
    function bind(pv, ta, repoFull, opts) {
      if (pv.getAttribute('data-live') === '1') return;
      pv.setAttribute('data-live', '1');
      var timer = null;
      pv._lpRefresh = function () {
        if (!ta.isConnected || !pv.isConnected) return;
        var text = ta.value || '';
        if (!text.trim()) { clear(pv); return; }      /* 删空 → 预览跟着删除 */
        if (pv.hidden) return;                       /* 收起时保留缓存，展开再比对 */
        if (text === (pv.getAttribute('data-src') || '')) return;  /* 没改就复用 DOM */
        mount(pv, text, repoFull, opts);
      };
      ta.addEventListener('input', function () {
        if (!ta.value.trim()) {                      /* 清空立即生效，不等防抖 */
          if (timer) { clearTimeout(timer); timer = null; }
          pv._lpRefresh(); return;
        }
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () { timer = null; pv._lpRefresh(); }, DELAY);
      });
    }
    function toggle(pv, ta, repoFull, opts) {
      bind(pv, ta, repoFull, opts);
      if (!pv.hidden) { pv.hidden = true; return; }  /* 收起：留 DOM 供复用 */
      var text = ta.value || '';
      if (!text.trim()) text = window.I18n.t('（无内容）');
      var need = (pv.getAttribute('data-src') || '') !== text || !pv.classList.contains('md');
      pv.hidden = false;
      var paint = function () {
        if (need) mount(pv, text, repoFull, opts);
        try { if (pv.scrollIntoView) pv.scrollIntoView({ block: 'nearest' }); } catch (e) {
     }
      };
      if (window.requestAnimationFrame) window.requestAnimationFrame(paint);
      else setTimeout(paint, 0);
    }
    return { bind: bind, toggle: toggle, refresh: refresh, fireInput: fireInput, clear: clear };
  })());

  function quickPreview(btn, pv, ta, repoFull) {
    /* 交给 LivePreview：展开期间删改正文，预览卡实时跟着变 */
    return LivePreview.toggle(pv, ta, repoFull, { preview: true });
  }

  /* ============ 新建议题 ============ */
  function newIssue(repo) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    var labels = [];
    var body =
      /* 议题 #36：仓库配了 ISSUE_TEMPLATE 时这里会展开分类卡片；没配就一直隐藏。
         放在最上面，用户第一眼就能选，不用先填一半再发现漏了模板。 */
      '<div class="field" id="itpl-wrap" hidden></div>' +
      window.I18n.t('<div class="field"><label>标题</label>') + UI.input({ id: 'it', placeholder: window.I18n.t("简洁描述问题") }) + '</div>' +
      window.I18n.t('<div class="field"><label>内容（支持 Markdown）</label>') +
      '<div class="rowflex" style="gap:4px;margin-bottom:6px">' + ['bold', 'italic', 'quote', 'code', 'link', 'list-unordered', 'tasklist'].map(function (i) {
        var t = i === 'link' ? ' title="' + window.I18n.t("上传附件") + '"' : '';
        return '<button class="btn sm" data-md="' + i + '"' + t + '>' + window.icon(i, 14) + '</button>';
      }).join('') +
      '<button class="btn sm" data-md="attach" title="' + window.I18n.t("插入图片或视频") + '">' + window.icon('image', 14) + '</button>' +
      window.I18n.t('<button class="btn sm" data-md="preview" style="margin-left:auto">预览</button></div>') +
      '<textarea class="textarea issue-body" id="ib" placeholder="' + window.I18n.t("详细描述、复现步骤、环境信息…") + '"></textarea></div>' +
      '<div id="prev" class="card" hidden style="padding:12px"></div>' +
      window.I18n.t('<div class="field"><label>标签</label><div id="lbwrap" class="rowflex wrap"><span class="muted tiny">加载中…</span></div></div>') +
      /* 官方新建议题侧栏：指派人、里程碑 */
      window.I18n.t('<div class="field"><label>指派人</label><div id="iawrap" class="rowflex wrap"><span class="muted tiny">加载中…</span></div></div>') +
      window.I18n.t('<div class="field"><label>里程碑</label><div id="imwrap" class="rowflex wrap"><span class="muted tiny">加载中…</span></div></div>');
    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: window.I18n.t("新建议题"), full: true, body: body,
      foot: UI.sheetFoot({ ok: window.I18n.t('提交') }),
      onMount: function () {
        var titleEl = root.querySelector('#it'), bodyEl = root.querySelector('#ib');
        var availableLabels = [];   // 阶段 AJ：模板/分类带的标签，仓库里真有的才提交

        /* ---------- 正文框自适应（议题 #36 后续反馈） ----------
           全局 .textarea 只有 120px，模板骨架一填就只露 4 行。
           这里按可视视口给下限、按内容 scrollHeight 自动增高到上限，
           键盘弹出 / 旋屏 / 分栏变化时重算。上限内不再出现「框里套框」
           的双滚动；超过上限才在框内滚。 */
        function fitBody() {
          try {
            var cs = getComputedStyle(document.documentElement);
            var vv = parseFloat(cs.getPropertyValue('--vvh')) || window.innerHeight || 720;
            if (!vv || vv < 200) vv = window.innerHeight || 720;
            var minH = Math.max(200, Math.round(vv * 0.42));
            var maxH = Math.max(minH, Math.round(vv * 0.62));
            var prev = bodyEl.style.height;
            bodyEl.style.height = 'auto';
            var want = Math.min(maxH, Math.max(minH, bodyEl.scrollHeight + 6));
            bodyEl.style.height = want + 'px';
            if (prev === 'auto') bodyEl.style.height = want + 'px';
          } catch (e) {
     /* 算不出来就交给 app.css 的 min-height 兜底 */ }
        }
        var onVV = function () { try { fitBody(); } catch (e) {
    } };
        bodyEl.addEventListener('input', onVV);
        window.addEventListener('resize', onVV);
        if (window.visualViewport && window.visualViewport.addEventListener) {
          window.visualViewport.addEventListener('resize', onVV);
        }
        var fitRaf = function () {
          if (window.requestAnimationFrame) window.requestAnimationFrame(fitBody);
          else setTimeout(fitBody, 0);
        };
   // 阶段 AJ：模板/分类带的标签，仓库里真有的才提交

        /* ---------- 议题 #36：议题模板 / 分类 ----------
           作者口径：不完整复刻网页端 Issue Forms 的必填校验与控件，
           只做「选一个分类 → 自动带出标题、正文骨架、标签」。
           任何一步失败都静默退化成原来的空白表单，绝不挡住开议题。 */
        var tplChosen = null, tplRequired = false;
        function syncLabelChips() {
          UI.$$('#lbwrap .chip[data-l]', root).forEach(function (c) {
            var on = labels.indexOf(c.getAttribute('data-l')) >= 0;
            c.style.opacity = on ? '1' : '.5';
            c.style.outline = on ? '2px solid var(--accent)' : '';
          });
        }
        var tplOwnLabels = [];   // 上一次分类自动带来的标签（不碰用户手动勾的）
        var manualLabels = [];   // 用户自己点过的标签
        var tplOwnBody = '';     // 上一次分类自动写进正文的骨架（原样）
        var tplOwnTitle = '';    // 上一次分类自动写的标题前缀
        /* 换分类时把「上一份自动填的东西」撤干净，再套新的。
           只撤自动填的、且仍保持原样的那一份：用户手打/改过的正文与标题
           一律不动（找不到精确匹配就跳过，不误删）。 */
        function undoOwn() {
          if (tplOwnBody) {
            var v = bodyEl.value, i = v.lastIndexOf(tplOwnBody);
            if (i >= 0) {
              var before = v.slice(0, i).replace(/\s+$/, '');
              var after = v.slice(i + tplOwnBody.length).replace(/^\s+/, '');
              bodyEl.value = before ? (after ? before + '\n\n' + after : before) : after;
            }
            tplOwnBody = '';
          }
          if (tplOwnTitle && titleEl.value === tplOwnTitle) titleEl.value = '';
          tplOwnTitle = '';
          tplOwnLabels.forEach(function (n) {
            if (manualLabels.indexOf(n) >= 0) return;
            var k = labels.indexOf(n);
            if (k >= 0) labels.splice(k, 1);
          });
          tplOwnLabels = [];
        }
        function applyTpl(t, quiet) {
          tplChosen = t;
          undoOwn();                 // 先消除上一次（含「空白议题」= null）
          if (!t) { syncLabelChips(); fitRaf(); return; }
          /* 模板的名字/标题/正文骨架在 issue-template.js 里存的是中文原句，
             到这一刻才翻译 —— 那边是模块级常量，早译就会锁死在启动语言。 */
          var ttl = window.I18n.t(t.title);
          var tbd = window.I18n.t(t.body);
          if (t.title && !titleEl.value.trim()) {
            titleEl.value = ttl;
            tplOwnTitle = ttl;
          }
          if (t.body && bodyEl.value.indexOf(tbd) < 0) {
            if (!bodyEl.value.trim()) bodyEl.value = tbd;
            else {
              bodyEl.value = bodyEl.value.replace(/\s*$/, '') + '\n\n' + tbd;
              if (!quiet) UI.toast(window.I18n.t('模板骨架已追加到正文末尾'));
            }
            tplOwnBody = tbd;
          }
          tplOwnLabels = (t.labels || []).slice();
          tplOwnLabels.forEach(function (n) {
            if (labels.indexOf(n) < 0) labels.push(n);
          });
          syncLabelChips();
          fitRaf();               // 模板骨架塞进去后把框撑开
          try { window.LivePreview.fireInput(bodyEl); } catch (e) {
     } // 预览同步
          if (!quiet) UI.toast(window.I18n.t('已套用模板：') + t.name);
        }
        if (window.IssueTemplates) {
          window.IssueTemplates.load(repo.full_name).then(function (d) {
            tplRequired = (d.blank === false && d.templates.length > 0);
            window.IssueTemplates.render(root.querySelector('#itpl-wrap'), d,
              function (t) { applyTpl(t, false); });
            /* 仓库关掉了「空白议题」时自动套第一个，别让用户点提交被拦 */
            if (tplRequired) applyTpl(d.templates[0], true);
          }).catch(function () { /* 没配模板 / 请求失败：保持原样 */ });
        }

        window.API.get('/repos/' + repo.full_name + '/labels', { per_page: 100 }, { cache: 60000 }).then(function (r) {
          var ls = r.data || [];
          availableLabels = ls.map(function (l) { return l.name; });
          root.querySelector('#lbwrap').innerHTML = ls.length ? ls.map(function (l) {
            return '<span class="chip" data-l="' + U.esc(l.name) + '" style="' + U.labelStyle(l.color) + '">' + U.esc(l.name) + '</span>';
          }).join('') : window.I18n.t('<span class="muted tiny">无可用标签</span>');
          UI.$$('#lbwrap .chip[data-l]', root).forEach(function (c) {
            c.onclick = function () {
              var n = c.getAttribute('data-l');
              var i = labels.indexOf(n);
              if (i >= 0) labels.splice(i, 1);
              else labels.push(n);
              /* 手动勾的标签不再被「切换分类」撤销 */
              var mi = manualLabels.indexOf(n);
              if (i >= 0 && mi >= 0) manualLabels.splice(mi, 1);
              else if (i < 0 && mi < 0) manualLabels.push(n);
              syncLabelChips();
            };
          });
          /* 模板常常比标签先回来，这里补一次，别让预置标签没高亮 */
          syncLabelChips();
        });
        /* ---- 指派人 / 里程碑（官方新建议题同款） ----
           只在仓库里真实存在的项才提交，避免无效值触发 422。 */
        var assignees = [], milestone = null, availAs = [], availMs = [];
        function drawMeta() {
          UI.$$('#iawrap .chip[data-a]', root).forEach(function (c) {
            var on = assignees.indexOf(c.getAttribute('data-a')) >= 0;
            c.style.outline = on ? '2px solid var(--accent)' : '';
            c.style.opacity = on ? '1' : '.6';
          });
          UI.$$('#imwrap .chip[data-m]', root).forEach(function (c) {
            var on = String(milestone) === c.getAttribute('data-m');
            c.style.outline = on ? '2px solid var(--accent)' : '';
            c.style.opacity = on ? '1' : '.6';
          });
        }
        window.API.get('/repos/' + repo.full_name + '/assignees', { per_page: 100 }, { cache: 60000 }).then(function (r) {
          var us = r.data || []; availAs = us.map(function (u) { return u.login; });
          root.querySelector('#iawrap').innerHTML = us.length ? us.map(function (u) {
            return '<span class="chip" data-a="' + U.esc(u.login) + '">' + window.icon('person', 13) + U.esc(u.login) + '</span>';
          }).join('') : window.I18n.t('<span class="muted tiny">无可指派协作者</span>');
          UI.$$('#iawrap .chip[data-a]', root).forEach(function (c) {
            c.onclick = function () {
              var n = c.getAttribute('data-a'), i = assignees.indexOf(n);
              if (i >= 0) assignees.splice(i, 1); else assignees.push(n);
              drawMeta();
            };
          });
          drawMeta();
        }).catch(function () { root.querySelector('#iawrap').innerHTML = ''; });
        window.API.get('/repos/' + repo.full_name + '/milestones', { state: 'open', per_page: 100 }, { cache: 30000 }).then(function (r) {
          var ms = r.data || []; availMs = ms.map(function (m) { return String(m.number); });
          root.querySelector('#imwrap').innerHTML = ms.length ? ms.map(function (m) {
            return '<span class="chip" data-m="' + m.number + '">' + window.icon('milestone', 13) + U.esc(m.title) + '</span>';
          }).join('') : window.I18n.t('<span class="muted tiny">没有开放的里程碑</span>');
          UI.$$('#imwrap .chip[data-m]', root).forEach(function (c) {
            c.onclick = function () {
              var v = c.getAttribute('data-m');
              milestone = String(milestone) === v ? null : +v;
              drawMeta();
            };
          });
          drawMeta();
        }).catch(function () { root.querySelector('#imwrap').innerHTML = ''; });
        UI.$$('[data-md]', root).forEach(function (b) {
          b.onclick = function () {
            var k = b.getAttribute('data-md');
            if (k === 'attach') {
              // 图片按钮：只选图片或视频
              window.Attach.pickInsert(b, bodyEl,
                { repoFull: repo.full_name, accept: 'image/*,video/*', hint: window.I18n.t("请选择图片或视频") });
              return;
            }
            if (k === 'link') {
              // 链条按钮：上传任意附件（不再插入空的链接语法）
              window.Attach.pickInsert(b, bodyEl,
                { repoFull: repo.full_name, accept: '*/*', hint: window.I18n.t("请选择要上传的文件") });
              return;
            }
            if (k === 'preview') {
              quickPreview(b, root.querySelector('#prev'), bodyEl, repo.full_name);
              return;
            }
            wrapSelection(bodyEl, k);
          };
        });
        root.querySelector('[data-yes]').onclick = function () {
          var t = titleEl.value.trim();
          if (!t) return UI.toast(window.I18n.t('请填写标题'));
          if (tplRequired && !tplChosen) return UI.toast(window.I18n.t('请先选择一个议题分类'));
          UI.loading(true);
          /* 模板/通用分类自带的标签若仓库里没有，部分仓库会因无效标签 422。
             标签接口还没回来时不拦（保持旧行为），回来后只提交真实存在的。 */
          var sendLabels = labels.slice().filter(function (n) {
            return availableLabels.length === 0 || availableLabels.indexOf(n) >= 0;
          });
          var payload = { title: t, body: bodyEl.value, labels: sendLabels };
          if (assignees.length) payload.assignees = assignees.filter(function (a) {
            return availAs.length === 0 || availAs.indexOf(a) >= 0;
          });
          if (milestone != null && (availMs.length === 0 || availMs.indexOf(String(milestone)) >= 0)) {
            payload.milestone = milestone;
          }
          window.API.post('/repos/' + repo.full_name + '/issues', payload).then(function (r) {
            UI.loading(false);
            UI.closeSheet(); UI.toast(window.I18n.t("议题已创建"));
            window.App.invalidate('/repos/' + repo.full_name + '/issues');
            /* 创建成功但响应体没带上 number 时不要崩 —— 回列表页就行，
             * 议题其实已经建好了。 */
            var num = r.data && r.data.number;
            window.Router.go(num
              ? '/' + repo.full_name + '/issues/' + num
              : '/' + repo.full_name + '/issues');
          }).catch(function (e) { UI.loading(false); UI.toast(window.I18n.t('创建失败：') + e.message); });
        };
        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        fitRaf();               // 首帧就按视口撑开，别等用户先点一下
      },
      onClose: function () {
        /* 弹层关掉后别把 resize 监听留在 window 上 */
        bodyEl.removeEventListener('input', onVV);
        window.removeEventListener('resize', onVV);
        if (window.visualViewport && window.visualViewport.removeEventListener) {
          window.visualViewport.removeEventListener('resize', onVV);
        }
      }
    });
  }
  window.newIssue = newIssue;

  /* ============ 新建拉取请求 ============ */

  /**
   * 列出仓库的分支名（用于「源分支 / 目标分支」两个下拉）。
   *
   * 用 /branches 而不是 /git/refs?refs/heads —— 前者带 protection 等信息、
   * 对私有仓库的权限也更宽松；只取名字，per_page 给满，够用。
   */
  function listBranches(fullName) {
    return window.API.get('/repos/' + fullName + '/branches',
      { per_page: 100 }, { cache: 60000 }).then(function (r) {
        return (r.data || []).map(function (b) { return b.name; });
      });
  }

  /**
   * 解析「来源仓库」这一栏用户敲的字符串。
   *
   * 支持四种写法，按用户实际会敲的顺序排：
   *   `main`               → 当前仓库的 main 分支（frok 里开同仓 PR 的常见写法）
   *   `owner:branch`       → owner 的同名仓库的 branch（GitHub 网页版的语法）
   *   `owner/repo`         → owner/repo 的默认分支
   *   `owner/repo:branch`  → owner/repo 的 branch
   *
   * 解析不了就返回 null，由调用方给出具体提示 —— 比默默当成当前仓库好，
   * 否则用户以为在往别的仓库提，实际提到了本仓库。
   */
  function parseHeadRepo(text, curFull, curOwner, curName) {
    text = String(text || '').trim().replace(/^\/+|\/+$/g, '');
    if (!text) return { full: curFull, branch: '', same: true };
    var full = curFull, branch = '';
    var ci = text.lastIndexOf(':');
    if (ci > 0) { branch = text.slice(ci + 1).trim(); text = text.slice(0, ci).trim(); }
    if (text.indexOf('/') >= 0) {
      var segs = text.split('/').filter(function (s) { return s; });
      if (segs.length !== 2) return null;
      full = segs[0] + '/' + segs[1];
    } else if (text) {
      // 只写了一个词：有冒号当 owner（`owner:branch`），没冒号当分支
      if (branch && ci > 0) full = text + '/' + curName;
      else { branch = text; full = curFull; }
    }
    if (!full || full.indexOf('/') < 0) return null;
    return { full: full, branch: branch, same: full.toLowerCase() === String(curFull).toLowerCase() };
  }

  function newPullRequest(repo) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    var me = (window.Session.user && window.Session.user.login) || '';
    var owner = (repo.owner && repo.owner.login) || String(repo.full_name).split('/')[0];
    var name = repo.name || String(repo.full_name).split('/')[1];
    var base = repo.default_branch || 'main';

    // 跨 fork 提 PR 时，「来源仓库」默认猜成自己的同名 fork（GitHub 网页版也是这个默认）
    var guessHead = (me && me.toLowerCase() !== String(owner).toLowerCase())
      ? me + '/' + name : repo.full_name;

    var st = { head: guessHead, headBranch: '', baseBranch: base };

    var body =
      window.I18n.t('<div class="field"><label>来源仓库</label>') +
      UI.input({ id: 'pr-head', mono: 1, value: guessHead, autocomplete: 'off',
          attrs: 'spellcheck="false"' }) +
      window.I18n.t('<div class="hint">从哪个仓库拉代码。支持 <span class="mono">owner/repo</span>、') +
      window.I18n.t('<span class="mono">owner:分支</span>，只写分支名则视为本仓库的分支。</div></div>') +

      window.I18n.t('<div class="field"><label>源分支 <span style="color:var(--danger)">*</span></label>') +
      '<div id="pr-hb-wrap">' + UI.input({ id: 'pr-hb', mono: 1,
            placeholder: window.I18n.t("选择来源仓库后自动加载"), autocomplete: 'off' }) + '</div></div>' +

      window.I18n.t('<div class="field"><label>目标分支 <span style="color:var(--danger)">*</span></label>') +
      '<div id="pr-bb-wrap">' + UI.input({ id: 'pr-bb', mono: 1, value: base, autocomplete: 'off' }) + '</div>' +
      window.I18n.t('<div class="hint">合进 ') + U.esc(owner) + '/' + U.esc(name) + window.I18n.t(' 的哪个分支。</div></div>') +

      window.I18n.t('<div class="field"><label>标题 <span style="color:var(--danger)">*</span></label>') +
      UI.input({ id: 'pr-title', placeholder: window.I18n.t("简洁描述这次改动") }) + '</div>' +

      window.I18n.t('<div class="field"><label>说明（支持 Markdown）</label>') +
      '<div class="rowflex" style="gap:4px;margin-bottom:6px">' + ['bold', 'italic', 'quote', 'code', 'link', 'list-unordered', 'tasklist'].map(function (i) {
        var t = i === 'link' ? ' title="' + window.I18n.t("上传附件") + '"' : '';
        return '<button class="btn sm" data-md="' + i + '"' + t + '>' + window.icon(i, 14) + '</button>';
      }).join('') +
      '<button class="btn sm" data-md="attach" title="' + window.I18n.t("插入图片或视频") + '">' + window.icon('image', 14) + '</button>' +
      window.I18n.t('<button class="btn sm" data-md="preview" style="margin-left:auto">预览</button></div>') +
      '<textarea class="textarea" id="pr-body" placeholder="' + window.I18n.t("改了什么、为什么改、怎么验证…") + '"></textarea></div>' +
      '<div id="pr-prev" class="card" hidden style="padding:12px"></div>' +

      window.I18n.t('<div class="field"><label>选项</label>') +
      '<label class="rowflex" style="gap:8px;padding:8px 0"><input type="checkbox" id="pr-draft" style="width:16px;height:16px">' +
      window.I18n.t("<span>创建为草稿（暂不请求审查）</span></label>") +
      '<label class="rowflex" style="gap:8px;padding:8px 0"><input type="checkbox" id="pr-maint" style="width:16px;height:16px" checked>' +
      window.I18n.t("<span>允许维护者修改此分支</span></label>") +
      '</div>' +

      '<div id="pr-cmp" class="card" hidden style="padding:10px 12px;margin-top:4px"></div>';

    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: window.I18n.t("新建拉取请求"), full: true, body: body,
      foot: UI.sheetFoot({ ok: window.I18n.t('创建') }),
      onMount: function () {
        var headEl = root.querySelector('#pr-head');
        var hbEl = root.querySelector('#pr-hb');
        var bbEl = root.querySelector('#pr-bb');
        var bodyEl = root.querySelector('#pr-body');
        var cmpEl = root.querySelector('#pr-cmp');
        var hbWrap = root.querySelector('#pr-hb-wrap');
        var bbWrap = root.querySelector('#pr-bb-wrap');

        /** 把 <input> 换成 <select>，保留当前值（值不在列表里就补进去） */
        function toSelect(wrap, id, names, value) {
          if (!names.length) return;
          if (value && names.indexOf(value) < 0) names = [value].concat(names);
          var sel = document.createElement('select');
          sel.className = 'input mono';
          sel.id = id;
          sel.innerHTML = names.map(function (n) {
            return '<option value="' + U.esc(n) + '"' + (n === value ? ' selected' : '') + '>' + U.esc(n) + '</option>';
          }).join('');
          var old = wrap.querySelector('#' + id);
          if (old) wrap.replaceChild(sel, old);
          else wrap.appendChild(sel);
          return sel;
        }

        /**
         * 加载某个仓库的分支列表并填充两个下拉。
         * 目标分支用当前仓库（repo）的列表，源分支用来源仓库的列表；
         * 同一个仓库时只请求一次，两个下拉共用。
         *
         * 注意：`pr-hb` / `pr-bb` 这两个节点会被 toSelect 整个换掉，
         * 所以每次重建后都要重新取一遍，不能攥着旧引用。
         */
        function loadBranches() {
          var hFull = st.head.full;
          var tFull = repo.full_name;
          var same = hFull.toLowerCase() === String(tFull).toLowerCase();

          hbWrap.innerHTML = UI.input({ id: 'pr-hb', mono: 1, placeholder: window.I18n.t("加载中…"), disabled: 1 });
          hbEl = root.querySelector('#pr-hb');

          var headP = listBranches(hFull);
          var baseP = same ? headP : listBranches(tFull);

          return Promise.all([headP, baseP]).then(function (arr) {
            var heads = arr[0] || [], bases = arr[1] || [];
            var wantBase = (st.baseBranch && bases.indexOf(st.baseBranch) >= 0)
              ? st.baseBranch
              : (heads.indexOf(base) >= 0 ? base : (bases[0] || base));
            st.baseBranch = wantBase;
            st.head.branches = heads;

            hbWrap.innerHTML = '';
            bbWrap.innerHTML = '';
            hbEl = toSelect(hbWrap, 'pr-hb', heads, st.headBranch || '');
            bbEl = toSelect(bbWrap, 'pr-bb', bases, wantBase);
            bindSelects();
            if (st.headBranch) loadCompare();
          }).catch(function (e) {
            hbWrap.innerHTML = UI.input({ id: 'pr-hb', mono: 1,
              placeholder: window.I18n.t("分支名（列表拉不到，手动填）") });
            hbEl = root.querySelector('#pr-hb');
            bindSelects();
            UI.toast(window.I18n.t("拉取分支列表失败：") + e.message);
          });
        }

        /* 下拉换值时重新比对：提交数、文件数、以及标题的自动填充都靠它 */
        function bindSelects() {
          if (hbEl) hbEl.onchange = loadCompare;
          if (bbEl) bbEl.onchange = loadCompare;
        }

        /** 比对选定的两个分支，显示「N 个提交 · M 个文件」并生成标题 */
        function loadCompare() {
          var h = st.head.full, hb = hbEl.value, bb = bbEl.value;
          if (!hb || !bb) { cmpEl.hidden = true; return; }
          st.headBranch = hb; st.baseBranch = bb;
          cmpEl.hidden = false;
          cmpEl.innerHTML = window.I18n.t('<span class="muted tiny">正在比对 ') + U.esc(hb) + ' → ' + U.esc(bb) + ' …</span>';
          window.API.get('/repos/' + repo.full_name + '/compare/' + encodeURIComponent(bb) + '...' +
            h.split('/')[0] + ':' + encodeURIComponent(hb), null, { cache: 0 }).then(function (r) {
            var d = r.data || {};
            var n = d.total_commits || 0;
            var files = (d.files || []).length;
            if (!n) {
              cmpEl.innerHTML = '<span class="muted tiny">' + window.icon('info', 14) +
                window.I18n.t(" 这两个分支没有差异，没什么可合并的。</span>");
              return;
            }
            cmpEl.innerHTML = '<div class="muted tiny" style="line-height:1.7">' +
              window.icon('git-commit', 13) + ' ' + n + window.I18n.t(" 个提交　") +
              window.icon('file', 13) + ' ' + files + window.I18n.t(" 个文件变更</div>") +
              ((d.commits && d.commits[0]) ? window.I18n.t('<div class="tiny" style="margin-top:4px">最新：') +
                U.esc(d.commits[0].commit.message.split('\n')[0]) + '</div>' : '');
            // 标题留空时用最新提交的标题兜底，跟 GitHub 网页版一样
            var tEl = root.querySelector('#pr-title');
            if (tEl && !tEl.value.trim() && d.commits && d.commits.length) {
              tEl.value = d.commits[d.commits.length - 1].commit.message.split('\n')[0].slice(0, 120);
            }
          }).catch(function (e) {
            var msg = e.status === 404 ? window.I18n.t("找不到这个分支，确认名字对不对")
              : e.status === 403 ? window.I18n.t("没有权限比对（来源仓库可能是私有的）") : e.message;
            cmpEl.innerHTML = '<span class="muted tiny">' + U.esc(msg) + '</span>';
          });
        }

        /** 来源仓库输入框 → 解析并重载分支 */
        function applyHead() {
          var p = parseHeadRepo(headEl.value, repo.full_name, owner, name);
          if (!p) { UI.toast(window.I18n.t("来源仓库格式不对，用 owner/repo 或 owner:分支")); return false; }
          var same = p.same;
          st.head = { full: p.full, branch: p.branch, same: same, branches: [] };
          st.headBranch = p.branch;
          if (p.branch) {
            // 直接给了分支名，分支列表慢慢加载，不阻塞
            st.baseBranch = base;
          }
          // 跨仓库时需要仓库对象来对齐默认分支；命中缓存就免一次请求
          if (!same) {
            var cached = window.API.cachedGet('/repos/' + p.full, null);
            if (cached && cached.data && cached.data.default_branch) {
              st.headRepo = cached.data;
            } else {
              window.API.get('/repos/' + p.full, null, { cache: 60000 }).then(function (r) {
                st.headRepo = r.data;
              }).catch(function (e) {
                UI.toast(window.I18n.t("读不到来源仓库 ") + p.full + '：' + e.message);
              });
            }
          } else {
            st.headRepo = repo;
          }
          return true;
        }

        headEl.onchange = function () { if (applyHead()) loadBranches(); };

        applyHead();
        loadBranches();

        UI.$$('[data-md]', root).forEach(function (b) {
          b.onclick = function () {
            var k = b.getAttribute('data-md');
            if (k === 'attach') {
              // 图片按钮：只选图片或视频
              window.Attach.pickInsert(b, bodyEl,
                { repoFull: repo.full_name, accept: 'image/*,video/*', hint: window.I18n.t("请选择图片或视频") });
              return;
            }
            if (k === 'link') {
              // 链条按钮：上传任意附件
              window.Attach.pickInsert(b, bodyEl,
                { repoFull: repo.full_name, accept: '*/*', hint: window.I18n.t("请选择要上传的文件") });
              return;
            }
            if (k === 'preview') {
              quickPreview(b, root.querySelector('#pr-prev'), bodyEl, repo.full_name);
              return;
            }
            wrapSelection(bodyEl, k);
          };
        });

        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        root.querySelector('[data-yes]').onclick = function () {
          // 提交前再解析一次：用户可能改了来源仓库却没触发 change（比如直接点创建）
          var p = parseHeadRepo(headEl.value, repo.full_name, owner, name);
          if (!p) return UI.toast(window.I18n.t("来源仓库格式不对，用 owner/repo 或 owner:分支"));
          var hFull = p.full;
          var hb = (hbEl.value || '').trim() || p.branch;
          var bb = (bbEl.value || '').trim();
          var title = root.querySelector('#pr-title').value.trim();
          if (!hb) return UI.toast(window.I18n.t("请选择源分支"));
          if (!bb) return UI.toast(window.I18n.t("请选择目标分支"));
          if (hb === bb && p.same) return UI.toast(window.I18n.t("源分支与目标分支不能相同"));
          if (!title) return UI.toast(window.I18n.t('请填写标题'));

          var payload = {
            title: title,
            body: bodyEl.value || '',
            /* head 的写法有讲究：跨仓库必须写 `owner:branch`，
             * 同仓库只写分支名 —— 写成 `owner:branch` 时 GitHub 会当成
             * 「从 owner 的同名 fork 拉」，自己的仓库反而报 head 无效。 */
            head: p.same ? hb : (hFull.split('/')[0] + ':' + hb),
            base: bb,
            draft: root.querySelector('#pr-draft').checked
          };
          if (root.querySelector('#pr-maint').checked) payload.maintainer_can_modify = true;

          UI.loading(true);
          window.API.post('/repos/' + repo.full_name + '/pulls', payload).then(function (r) {
            UI.loading(false);
            UI.closeSheet();
            UI.toast(window.I18n.t("拉取请求已创建"));
            window.App.invalidate('/repos/' + repo.full_name + '/pulls');
            var num = r.data && r.data.number;
            /* 创建成功但响应体没带 number 时不要崩 —— 列表刷新一下就行，
             * PR 其实已经建好了（跟 newIssue 同样的处理）。 */
            window.Router.go(num
              ? '/' + repo.full_name + '/pull/' + num
              : '/' + repo.full_name + '/pulls');
          }).catch(function (e) { UI.loading(false); UI.toast(window.I18n.t('创建失败：') + prErrorText(e)); });
        };
      }
    });
  }

  /**
   * 把 GitHub 建 PR 时最常见的几个 422 翻译成人话。
   * 原文太术语化（"Validation Failed"），用户看不出该改哪儿。
   */
  function prErrorText(e) {
    var msg = (e && e.message) || window.I18n.t('未知错误');
    var errs = e && e.data && e.data.errors;
    if (errs && errs.length && errs[0].message) msg = errs[0].message;
    if (/already exists/i.test(msg)) return window.I18n.t("这两个分支之间已经有未关闭的拉取请求了");
    if (/no commits between/i.test(msg)) return window.I18n.t("源分支与目标分支没有差异，没什么可合并的");
    if (/not all refs are readable|invalid head/i.test(msg)) return window.I18n.t("来源分支不存在或不可读，检查一下仓库名和分支名");
    if (/permission/i.test(msg)) return window.I18n.t("没有权限从该来源分支创建拉取请求");
    return msg;
  }
  window.newPullRequest = newPullRequest;

  /* ============ 新建 / 导入仓库 ============ */

  /**
   * 生成一个可复用的「克隆地址」控件（表单预览与创建成功弹窗共用）。
   * @param {string} id      控件唯一后缀
   * @param {object} opts    {https, ssh, zip, hint}
   */
  function cloneWidget(id, opts) {
    opts = opts || {};
    return '<div class="clone-box" style="border-top:0;padding-top:0;margin-top:10px" data-clone="' + id + '">' +
      '<div class="clone-seg" id="seg-' + id + '">' +
      '<button data-k="https" class="active">HTTPS</button>' +
      '<button data-k="ssh">SSH</button>' +
      (opts.zip ? '<button data-k="zip">ZIP</button>' : '') +
      '</div>' +
      '<div class="clone-row">' +
      UI.input({ id: 'in-' + id, type: 'text', autocomplete: 'off',
          attrs: 'readonly spellcheck="false"', placeholder: window.I18n.t('输入仓库名称后自动生成') }) +
      '<button class="btn" id="cp-' + id + '" title="' + U.esc(window.I18n.t('复制')) + '">' + window.icon('copy', 14) + '</button>' +
      '</div>' +
      '<div class="clone-tip" id="tip-' + id + '">' + (opts.hint || window.I18n.t('点击输入框可全选地址，长按可复制。')) + '</div>' +
      '</div>';
  }

  /** 绑定克隆控件行为；返回 {set: fn({https,ssh,zip})} 供外部更新地址 */
  function bindClone(root, id) {
    var seg = root.querySelector('#seg-' + id);
    var input = root.querySelector('#in-' + id);
    var copyBtn = root.querySelector('#cp-' + id);
    var urls = {};
    var kind = 'https';

    var paint = function () {
      if (!input) return;
      input.value = urls[kind] || (urls.https || '');
      input.title = urls[kind] || '';
    };
    if (seg) {
      UI.$$('button', seg).forEach(function (b) {
        b.onclick = function () {
          kind = b.getAttribute('data-k');
          UI.$$('button', seg).forEach(function (x) { x.classList.toggle('active', x === b); });
          paint();
        };
      });
    }
    if (input) {
      input.onclick = function () { input.focus(); input.select(); };
      input.onfocus = function () {
        if (input.selectionStart === input.selectionEnd) input.setSelectionRange(0, input.value.length);
      };
    }
    if (copyBtn) {
      copyBtn.onclick = function () {
        var v = urls[kind] || urls.https || '';
        if (!v) return UI.toast(window.I18n.t("请先填写仓库名称"));
        UI.copy(v, kind === 'zip' ? window.I18n.t('下载链接已复制') : window.I18n.t('克隆地址已复制'));
        var old = copyBtn.innerHTML;
        copyBtn.innerHTML = window.icon('check', 14);
        setTimeout(function () { copyBtn.innerHTML = old; }, 1400);
      };
    }
    return {
      set: function (u) { urls = u || {}; paint(); }
    };
  }

  /** 根据账号与仓库名生成三种克隆地址 */
  function cloneUrls(owner, name) {
    if (!owner || !name) return {};
    return {
      https: 'https://github.com/' + owner + '/' + name + '.git',
      ssh: 'git@github.com:' + owner + '/' + name + '.git',
      zip: 'https://github.com/' + owner + '/' + name + '/archive/refs/heads/main.zip'
    };
  }

  function newRepo(opts) {
    opts = opts || {};
    if (!window.Session.isLogin) {
      return UI.confirm(window.I18n.t("需要登录"), window.I18n.t("创建仓库需要先登录 GitHub 账号。"), window.I18n.t('去登录')).then(function (ok) {
        if (ok) window.Router.go('/login');
      });
    }
    var owner = (window.Session.user && window.Session.user.login) || '';
    var gitignore = [
      { v: '', t: window.I18n.t('无') }, { v: 'Node', t: 'Node' }, { v: 'Python', t: 'Python' },
      { v: 'Java', t: 'Java' }, { v: 'Android', t: 'Android' }, { v: 'Gradle', t: 'Gradle' },
      { v: 'C++', t: 'C++' }, { v: 'Go', t: 'Go' }, { v: 'Rust', t: 'Rust' },
      { v: 'Swift', t: 'Swift' }, { v: 'Xcode', t: 'Xcode' }, { v: 'VisualStudio', t: 'Visual Studio' }
    ];
    var licenses = [
      { v: '', t: window.I18n.t('无') }, { v: 'mit', t: 'MIT License' }, { v: 'apache-2.0', t: 'Apache License 2.0' },
      { v: 'gpl-3.0', t: 'GNU GPLv3' }, { v: 'agpl-3.0', t: 'GNU AGPLv3' },
      { v: 'lgpl-3.0', t: 'GNU LGPLv3' }, { v: 'mpl-2.0', t: 'Mozilla Public License 2.0' },
      { v: 'bsd-3-clause', t: 'BSD 3-Clause' }, { v: 'unlicense', t: 'The Unlicense' }
    ];

    var body =
      '<div class="seg-wrap" style="margin-bottom:12px">' + UI.seg('nmode', [
        { key: 'create', label: window.I18n.t('新建仓库') }, { key: 'import', label: window.I18n.t('导入仓库') }], 'create') + '</div>' +
      '<div class="card" style="margin:0 0 12px;padding:12px">' +
      window.I18n.t('<div class="muted tiny">仓库将创建在你的账号 <b>@') + U.esc(owner) + window.I18n.t('</b> 下</div></div>') +

      /* ---------- 新建模式 ---------- */
      '<div id="m-create">' +
      window.I18n.t('<div class="field"><label>仓库名称 <span style="color:var(--danger)">*</span></label>') +
      UI.input({ id: 'rn', placeholder: 'my-awesome-project', autocomplete: 'off',
          autocapitalize: 'off', autocorrect: 'off', attrs: 'spellcheck="false"' }) +
      window.I18n.t('<div class="hint">只能包含字母、数字、连字符（-）、下划线（_）和点（.）</div></div>') +
      window.I18n.t('<div class="field"><label>简介</label>') +
      UI.input({ id: 'rd', placeholder: window.I18n.t("一句话描述这个仓库（可选）") }) + '</div>' +
      window.I18n.t('<div class="field"><label>可见性</label>') +
      '<div class="newrepo-radio on" data-vis="public"><span class="dot"></span><span class="grow">' +
      '<span class="rt">' + window.I18n.t('公开') + '</span><span class="rd">' + window.I18n.t('任何人都可以看到这个仓库') + '</span></span></div>' +
      '<div class="newrepo-radio" data-vis="private"><span class="dot"></span><span class="grow">' +
      '<span class="rt">' + window.I18n.t('私有') + '</span><span class="rd">' + window.I18n.t('只有你和你选择的人可以看到') + '</span></span></div>' +
      '</div>' +
      window.I18n.t('<div class="field"><label>初始化选项</label>') +
      '<label class="rowflex" style="gap:8px;padding:8px 0"><input type="checkbox" id="rreadme" checked style="width:16px;height:16px">' +
      window.I18n.t("<span>添加 README 文件</span></label>") +
      '<div class="subfield">' +
      window.I18n.t('<label class="tiny muted">.gitignore 模板</label>') +
      '<select class="input" id="rgi">' + gitignore.map(function (g) {
        return '<option value="' + U.esc(g.v) + '">' + U.esc(g.t) + '</option>';
      }).join('') + '</select></div>' +
      '<div class="subfield">' +
      window.I18n.t('<label class="tiny muted">开源许可证</label>') +
      '<select class="input" id="rlic">' + licenses.map(function (l) {
        return '<option value="' + U.esc(l.v) + '">' + U.esc(l.t) + '</option>';
      }).join('') + '</select></div>' +
      '</div>' +
      /* 克隆地址实时预览 */
      window.I18n.t('<div class="field"><label>克隆地址（创建后即可使用）</label>') +
      cloneWidget('new', { hint: window.I18n.t("地址会随仓库名称自动生成，可先复制备用。") }) +
      '</div>' +
      '</div>' +

      /* ---------- 导入模式 ---------- */
      '<div id="m-import" hidden>' +
      window.I18n.t('<div class="field"><label>源仓库地址 <span style="color:var(--danger)">*</span></label>') +
      UI.input({ id: 'iurl', type: 'text', placeholder: window.I18n.t('https://github.com/用户名/仓库.git'),
          autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
          attrs: 'spellcheck="false"' }) +
      window.I18n.t('<div class="hint">填写要导入的 Git 仓库地址，支持 GitHub / GitLab / Bitbucket 等公开仓库。</div></div>') +
      window.I18n.t('<div class="field"><label>新仓库名称 <span style="color:var(--danger)">*</span></label>') +
      UI.input({ id: 'iname', placeholder: window.I18n.t("导入后在你账号下的仓库名"),
          autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
          attrs: 'spellcheck="false"' }) + '</div>' +
      window.I18n.t('<div class="field"><label>可见性</label>') +
      '<div class="newrepo-radio on" data-vis="public"><span class="dot"></span><span class="grow">' +
      '<span class="rt">' + window.I18n.t('公开') + '</span><span class="rd">' + window.I18n.t('任何人都可以看到这个仓库') + '</span></span></div>' +
      '<div class="newrepo-radio" data-vis="private"><span class="dot"></span><span class="grow">' +
      '<span class="rt">' + window.I18n.t('私有') + '</span><span class="rd">' + window.I18n.t('只有你和你选择的人可以看到') + '</span></span></div>' +
      '</div>' +
      '<div class="card" style="padding:12px;margin-bottom:12px">' +
      window.I18n.t('<div class="muted tiny">导入说明</div>') +
      '<div class="tiny muted" style="margin-top:6px;line-height:1.6">' +
      window.I18n.t("GitHub 会在服务端拉取源仓库的全部提交历史与分支，大型仓库可能需要较长时间。") +
      window.I18n.t("导入开始后可在仓库页查看进度。</div></div>") +
      window.I18n.t('<div class="field"><label>克隆地址（创建后即可使用）</label>') +
      cloneWidget('imp', { hint: window.I18n.t("地址会随新仓库名称自动生成，可先复制备用。") }) +
      '</div>' +
      '</div>';

    var root = document.getElementById('sheet-root');
    var mode = 'create';
    UI.sheet({
      title: window.I18n.t('新建仓库'), full: true, body: body,
      foot: UI.sheetFoot({ ok: window.I18n.t('创建仓库') }),
      onMount: function () {
        var vis = { create: 'public', import: 'public' };
        var cloneNew = bindClone(root, 'new');
        var cloneImp = bindClone(root, 'imp');
        var nameEl = root.querySelector('#rn');
        var impUrl = root.querySelector('#iurl');
        var impName = root.querySelector('#iname');

        // 可见性单选（两个模式各自独立）
        var bindRadios = function () {
          UI.$$('.newrepo-radio', root).forEach(function (r) {
            r.onclick = function () {
              var box = r.closest('#m-create') || r.closest('#m-import');
              if (!box) return;
              var m = box.id === 'm-import' ? 'import' : 'create';
              vis[m] = r.getAttribute('data-vis');
              UI.$$('.newrepo-radio', box).forEach(function (x) { x.classList.toggle('on', x === r); });
            };
          });
        };
        bindRadios();

        // ---- 模式切换 ----
        UI.$$('#nmode button', root).forEach(function (b) {
          b.onclick = function () {
            mode = b.getAttribute('data-v');
            UI.$$('#nmode button', root).forEach(function (x) { x.classList.toggle('active', x === b); });
            root.querySelector('#m-create').hidden = mode !== 'create';
            root.querySelector('#m-import').hidden = mode !== 'import';
            root.querySelector('[data-yes]').textContent = mode === 'import' ? window.I18n.t('导入仓库') : window.I18n.t("创建仓库");
            setTimeout(function () {
              if (mode === 'create') nameEl.focus(); else impUrl.focus();
            }, 120);
          };
        });

        // ---- 实时生成克隆地址 ----
        var syncClone = function () {
          var n = nameEl.value.trim();
          cloneNew.set(cloneUrls(owner, n));
          var in2 = impName.value.trim();
          cloneImp.set(cloneUrls(owner, in2));
        };
        // 仓库名：空格转连字符（对齐官网）
        nameEl.addEventListener('input', function () {
          var p = nameEl.selectionStart;
          var v = nameEl.value.replace(/\s+/g, '-');
          if (v !== nameEl.value) { nameEl.value = v; nameEl.setSelectionRange(p, p); }
          syncClone();
        });
        // 从源地址自动推断新仓库名
        impUrl.addEventListener('input', function () {
          if (!impName.dataset.touched) {
            var m = impUrl.value.trim().match(/\/([^\/]+?)(?:\.git)?$/);
            if (m) impName.value = m[1];
          }
          syncClone();
        });
        impName.addEventListener('input', function () {
          impName.dataset.touched = '1';
          impName.value = impName.value.replace(/\s+/g, '-');
          syncClone();
        });
        syncClone();
        setTimeout(function () { nameEl.focus(); }, 260);

        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        root.querySelector('[data-yes]').onclick = function () {
          if (mode === 'import') return doImport();
          return doCreate();
        };

        // ---- 新建 ----
        function doCreate() {
          var name = nameEl.value.trim();
          if (!name) return UI.toast(window.I18n.t("请填写仓库名称"));
          if (!/^[A-Za-z0-9._-]+$/.test(name)) return UI.toast(window.I18n.t('仓库名只能包含字母、数字、- _ .'));
          var payload = {
            name: name,
            description: (root.querySelector('#rd').value || '').trim() || null,
            private: vis.create === 'private',
            has_issues: true, has_projects: true, has_wiki: true,
            auto_init: !!root.querySelector('#rreadme').checked
          };
          var gi = root.querySelector('#rgi').value;
          var lic = root.querySelector('#rlic').value;
          if (gi) payload.gitignore_template = gi;
          if (lic) payload.license_template = lic;

          UI.loading(true);
          window.API.post('/user/repos', payload).then(function (r) {
            UI.loading(false);
            afterCreate(r.data, name);
          }).catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t('创建失败：') + (e.status === 422 ? window.I18n.t("仓库名已存在或不可用") : e.message));
          });
        }

        // ---- 导入 ----
        function doImport() {
          var src = impUrl.value.trim();
          var name = impName.value.trim();
          if (!src) return UI.toast(window.I18n.t("请填写源仓库地址"));
          if (!/^(https?:\/\/|git@)/.test(src)) return UI.toast(window.I18n.t('源地址需以 https:// 或 git@ 开头'));
          if (!name) return UI.toast(window.I18n.t("请填写新仓库名称"));
          if (!/^[A-Za-z0-9._-]+$/.test(name)) return UI.toast(window.I18n.t('仓库名只能包含字母、数字、- _ .'));

          UI.loading(true);
          // 1) 先建一个空仓库（不用 auto_init，导入需要空仓库）
          window.API.post('/user/repos', {
            name: name,
            private: vis.import === 'private',
            has_issues: true, has_projects: true, has_wiki: true,
            auto_init: false
          }).then(function (r) {
            // 2) 发起导入
            /* 建仓库这一步如果没返回 full_name，说明请求没真的成功，
             * 别拿 undefined 去拼下一请求的 URL —— 那样既看不出错在哪，
             * 还会在 )/import 这种畸形地址上再失败一次。 */
            var full = r.data && r.data.full_name;
            if (!full) throw new Error(window.I18n.t("仓库创建失败，请重试"));
            return window.API.put('/repos/' + full + '/import',
              { vcs: 'git', vcs_url: src }).then(function () {
              return { data: { full_name: full } };
            });
          }).then(function (repo) {
            UI.loading(false);
            try { window.App.invalidate('/user/repos'); } catch (e) {
    }
            UI.closeSheet();
            UI.toast(window.I18n.t("导入已开始，可在仓库页查看进度"));
            window.Router.go('/' + repo.full_name + '?importing=1');
          }).catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t("导入失败：") + (e.status === 422 ? window.I18n.t("仓库名已存在，或源地址不可访问") : e.message));
          });
        }

        /** 创建/导入成功后：弹层展示仓库信息 + 克隆地址，再前往仓库 */
        function afterCreate(repo, name) {
          try { window.App.invalidate('/user/repos'); } catch (e) {
    }
          try { window.App.cacheDel('repo_' + repo.full_name); } catch (e) {
    }
          var full = repo.full_name || (owner + '/' + name);
          var url = repo.html_url || ('https://github.com/' + full);
          // sheet() 会整体替换 sheet-root，必须先收起当前弹层
          UI.closeSheet();
          setTimeout(function () {
            var r2 = document.getElementById('sheet-root');
            UI.sheet({
              title: window.I18n.t("仓库已创建"),
              body: '<div class="card" style="padding:14px;margin-bottom:12px">' +
                '<div class="rowflex" style="gap:10px;align-items:center">' +
                '<span class="ok-badge">' + window.icon('check', 15) + '</span>' +
                '<span class="grow"><b>' + U.esc(full) + '</b>' +
                '<div class="tiny muted" style="margin-top:2px">' + (repo.private ? window.I18n.t('私有仓库') : window.I18n.t('公开仓库')) +
                window.I18n.t(" · 可直接克隆到本地</div></span></div></div>") +
                window.I18n.t('<div class="field"><label>克隆地址</label>') + cloneWidget('done', { zip: true }) + '</div>',
              foot: UI.sheetFoot({ cancel: window.I18n.t('留在首页'), ok: window.I18n.t('前往仓库') }),
              onMount: function () {
                var u = cloneUrls(owner, name);
                u.zip = url + '/archive/refs/heads/main.zip';
                bindClone(r2, 'done').set(u);
                r2.querySelector('[data-no]').onclick = function () {
                  UI.closeSheet();
                  window.Router.reload();
                };
                r2.querySelector('[data-yes]').onclick = function () {
                  UI.closeSheet();
                  window.Router.go('/' + full);
                };
              }
            });
          }, 60);
        }
      }
    });
  }
  window.newRepo = newRepo;

  function wrapSelection(ta, kind) {
    var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value, sel = v.substring(s, e);
    var map = { bold: ['**', '**'], italic: ['*', '*'], code: ['`', '`'], quote: ['\n> ', ''], link: ['[](', ')'], 'list-unordered': ['\n- ', ''], tasklist: ['\n- [ ] ', ''] };
    var p = map[kind] || ['', ''];
    ta.value = v.substring(0, s) + p[0] + sel + p[1] + v.substring(e);
    try { window.LivePreview.fireInput(ta); } catch (e) {
     }
    ta.focus();
    ta.selectionStart = s + p[0].length; ta.selectionEnd = s + p[0].length + sel.length;
  }
  window.wrapSelection = wrapSelection;

  /** 把文本插到光标处（插图 / 插视频用） */
  function insertAtCursor(ta, text) {
    var s = ta.selectionStart, e = ta.selectionEnd;
    if (s == null || s < 0) s = e = ta.value.length;
    ta.value = ta.value.substring(0, s) + text + ta.value.substring(e);
    try { window.LivePreview.fireInput(ta); } catch (e) {
     }
    var pos = s + text.length;
    ta.focus();
    try { ta.setSelectionRange(pos, pos); } catch (err) {
     }
  }
  window.insertAtCursor = insertAtCursor;
  /* ============================================================
   * 协作者与邀请
   *
   * 核心是五个权限等级，先把话说清楚：
   *   Read     能看、能 clone、能开议题、能评论
   *   Triage   + 能管议题和 PR（打标签、指派、关里程碑、标重复），一行代码都不能写
   *   Write    + 能推分支、能合并 PR（日常协作者默认档）
   *   Maintain + 能管仓库大部分设置（分支保护、webhook 这类），
   *             但不能删仓库、不能转让、不能改可见性
   *   Admin    全部 —— 删仓库、转让、改可见性、管安全设置、再邀请别人
   *
   * ⚠️ GitHub 对同一件事用了三套叫法，这里集中映射一次，别散在业务代码里：
   *   - 协作者列表 / 加人改权限：pull / triage / push / maintain / admin
   *   - 邀请（列出、改、撤）    ：read / triage / write / maintain / admin
   *   - 查某个人的权限          ：read / write / admin
   * 对外一律用左边的 key，真正发请求前再换成那套接口认的词。
   * 混着写的话，「Read」在邀请那边得发成 read、在协作者那边得发成 pull，
   * 写反了不报错，只是等级对不上 —— 这种错最难查。
   * ============================================================ */
  /* 说明文案同样只存中文原句，pickLevel 渲染时再 t() —— 否则启动语言被冻结 */
  var COLLAB_LEVELS = [
    { key: 'pull', inv: 'read', label: 'Read', cn: '只读', icon: 'eye',
      desc: '能看、能 clone、能开议题、能评论。给只是想围观的人。' },
    { key: 'triage', inv: 'triage', label: 'Triage', cn: '分类', icon: 'tag',
      desc: '上面全部，外加能管议题和 PR —— 打标签、指派、关里程碑、标重复。但一行代码都不能写。适合帮你当客服、整理议题的人。' },
    { key: 'push', inv: 'write', label: 'Write', cn: '写', icon: 'pencil',
      desc: '上面全部，外加能推分支、能合并 PR。日常协作者默认给这个。' },
    { key: 'maintain', inv: 'maintain', label: 'Maintain', cn: '维护', icon: 'gear',
      desc: '上面全部，外加能管仓库大部分设置（分支保护、webhook 这类）。但不能删仓库、不能转让、不能改可见性。' },
    { key: 'admin', inv: 'admin', label: 'Admin', cn: '管理员', icon: 'shield',
      desc: '全部 —— 删仓库、转让、改可见性、管安全设置、再邀请别人。' }
  ];

  function levelOf(key) {
    for (var i = 0; i < COLLAB_LEVELS.length; i++) {
      if (COLLAB_LEVELS[i].key === key) return COLLAB_LEVELS[i];
    }
    return null;
  }

  /** 邀请接口认 read/write，协作者接口认 pull/push —— 发请求前换一下 */
  function levelToInvite(key) { var l = levelOf(key); return l ? l.inv : key; }

  /** 服务端返回的角色名（read / write / admin / …）→ 内部 key */
  function roleToLevel(role) {
    if (role === 'admin') return 'admin';
    if (role === 'maintain') return 'maintain';
    if (role === 'write') return 'push';
    if (role === 'triage') return 'triage';
    if (role === 'read') return 'pull';
    return null;
  }

  /** 从 permissions 布尔集合里取最高的那一档（由高到低扫） */
  function permLevel(p) {
    if (!p) return null;
    for (var i = COLLAB_LEVELS.length - 1; i >= 0; i--) {
      if (p[COLLAB_LEVELS[i].key]) return COLLAB_LEVELS[i].key;
    }
    return null;
  }

  function levelText(key) {
    var l = levelOf(key);
    return l ? l.label + '（' + window.I18n.t(l.cn) + '）' : (key || window.I18n.t('未知'));
  }

  /**
   * 我在这个仓库是第几档。
   * 仓库对象自带 permissions 就直接用它，省一次请求 —— 但搜索结果、页面缓存
   * 里那份常常不带这个字段，那时才去问一次 /collaborators/:me/permission。
   */
  function myLevel(repo) {
    var me = window.Session.user && window.Session.user.login;
    if (!me) return Promise.resolve(null);
    var owner = repo.owner || {};
    if (owner.login && owner.login === me) return Promise.resolve('admin');
    var lv = permLevel(repo.permissions);
    if (lv) return Promise.resolve(lv);
    return window.API
      .get('/repos/' + repo.full_name + '/collaborators/' + encodeURIComponent(me) + '/permission')
      .then(function (r) { return roleToLevel(r.data && r.data.permission); })
      .catch(function () { return null; });
  }

  /** 五档选择器：每档都带一句说明，不然光看 Read/Triage 没人知道差在哪 */
  function pickLevel(title, cur, onPick) {
    var body = window.I18n.t('<div class="tiny muted" style="padding:0 0 8px">点一档就立刻生效。</div>') +
      '<div class="list">' + COLLAB_LEVELS.map(function (l) {
        return '<button class="list-row" data-k="' + U.esc(l.key) + '">' +
          '<span class="row-main">' +
          '<span class="row-title">' + U.esc(l.label + '（' + window.I18n.t(l.cn) + '）') +
          (l.key === cur ? window.I18n.t('　<span class="chip" style="padding:0 6px">当前</span>') : '') + '</span>' +
          '<span class="row-desc">' + U.esc(window.I18n.t(l.desc)) + '</span>' +
          '</span>' +
          (l.key === cur ? '<span class="row-side">' + window.icon('check', 16) + '</span>' : '') +
          '</button>';
      }).join('') + '</div>';
    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: title, body: body, full: true,
      onMount: function () {
        UI.$$('.list-row', root).forEach(function (b) {
          b.onclick = function () {
            var k = b.getAttribute('data-k');
            UI.closeSheet();
            onPick(k);
          };
        });
      }
    });
  }

  /** 协作者那一页 */
  function tabCollaborators(repo, ctx, box) {
    var me = (window.Session.user && window.Session.user.login) || '';
    var ownerLogin = (repo.owner && repo.owner.login) || '';
    var mine = null, people = [], invites = [], isAdmin = false;
    var listErr = '', invErr = '';

    function rowBtn(o) {
      /* 置灰而不是隐藏：让人看见「有这个操作，只是我现在级别不够」，
         比整个按钮消失更容易理解为什么不能用 */
      return '<button class="btn block' + (o.primary ? ' primary' : '') + '" id="' + o.id + '"' +
        (o.on ? '' : ' disabled') + '>' +
        window.icon(o.icon, 15) + ' ' + U.esc(o.label) + '</button>';
    }

    /** 一个人当前是第几档：permissions 优先，退回 role_name */
    function levelOfUser(u) {
      return permLevel(u && u.permissions) || roleToLevel(u && u.role_name) || 'pull';
    }

    function personRow(u) {
      var level = levelOfUser(u);
      var lv = levelOf(level) || {};
      return '<button class="list-row" data-u="' + U.esc(u.login) + '">' +
        UI.avatar(u.login, u.avatar_url, 32) +
        '<span class="row-main">' +
        '<span class="row-title">' + U.esc(u.login) +
        (u.login === ownerLogin ? window.I18n.t(' <span class="chip" style="padding:0 6px">所有者</span>') : '') +
        (u.login === me ? window.I18n.t(' <span class="chip" style="padding:0 6px">我</span>') : '') + '</span>' +
        '<span class="row-desc">' + U.esc(levelText(level)) + '</span>' +
        '</span>' +
        '<span class="row-side">' + window.icon(lv.icon || 'person', 16) + '</span>' +
        '</button>';
    }

    function inviteRow(v) {
      var who = (v.invitee && v.invitee.login) || v.email || window.I18n.t("（未知）");
      var level = roleToLevel(v.permissions) || 'pull';
      return '<button class="list-row" data-v="' + U.esc(String(v.id)) + '">' +
        UI.avatar(who, v.invitee && v.invitee.avatar_url, 32) +
        '<span class="row-main">' +
        '<span class="row-title">' + U.esc(who) + '</span>' +
        '<span class="row-desc">' + U.esc(levelText(level)) + window.I18n.t('　待接受</span>') +
        '</span>' +
        '<span class="row-side">' + window.icon('hourglass', 16) + '</span>' +
        '</button>';
    }

    function draw() {
      box.innerHTML =
        /* ---- 我的权限 ---- */
        window.I18n.t('<div class="set-group-title">我的权限</div>') +
        '<div class="card" style="padding:14px">' +
        '<div class="rowflex" style="gap:10px;align-items:flex-start">' +
        '<span style="flex:none;margin-top:2px">' + window.icon((levelOf(mine) || {}).icon || 'person', 18) + '</span>' +
        '<span class="grow"><b>' + U.esc(me || window.I18n.t('未登录')) + '　' + U.esc(levelText(mine)) + '</b>' +
        '<div class="tiny muted" style="margin-top:4px;line-height:1.5">' +
        U.esc(window.I18n.t((levelOf(mine) || {}).desc || "取不到你的权限，可能没有访问这个仓库。")) +
        '</div></span></div>' +
        (isAdmin ? '' : '<div class="tiny muted" style="margin-top:10px">' +
          window.I18n.t("邀请、改权限、移除都只有 Admin 能做，下面的按钮已置灰。</div>")) +
        '</div>' +

        /* ---- 协作者 ---- */
        '<div class="section"></div>' +
        window.I18n.t('<div class="set-group-title">协作者（') + people.length + '）</div>' +
        (people.length ? '<div class="list">' + people.map(personRow).join('') + '</div>'
          : '<div class="card" style="padding:12px 14px"><div class="tiny muted">' +
            (listErr || window.I18n.t("还没有协作者。")) + '</div></div>') +
        (people.length ? '<div class="tiny muted" style="padding:8px 14px 0;line-height:1.5">' +
          window.I18n.t("点一条 = 改权限；长按一条 = 移除等操作。</div>") : '') +
        '<div class="card" style="margin-top:12px">' +
        rowBtn({ id: 'cb-inv', icon: 'person', label: window.I18n.t('邀请协作者'), primary: true, on: isAdmin }) +
        '</div>' +

        /* ---- 待处理邀请 ---- */
        '<div class="section"></div>' +
        window.I18n.t('<div class="set-group-title">待处理邀请（') + invites.length + '）</div>' +
        (invites.length ? '<div class="list">' + invites.map(inviteRow).join('') + '</div>'
          : '<div class="card" style="padding:12px 14px"><div class="tiny muted">' +
            (invErr || window.I18n.t("没有待处理的邀请。")) + '</div></div>') +

        /* ---- 说明 ---- */
        '<div class="card" style="padding:12px 14px;margin-top:12px"><div class="tiny muted">' +
        window.I18n.t("组织内的成员点了就立刻生效；组织外的人会收到一封邀请邮件，进到上面") +
        window.I18n.t("「待处理邀请」里，接受之后才算是协作者。移除某人后他已经 fork 出去的") +
        window.I18n.t("仓库不受影响。</div></div>");

      UI.noticeRefresh(box);
      bind();
    }

    function bind() {
      var inv = UI.$('#cb-inv', box);
      if (inv && !inv.disabled) inv.onclick = function () { doInvite(); };

      UI.$$('[data-u]', box).forEach(function (b) {
        /* 长按走菜单（移除等破坏性操作藏在这里，避免手滑点错），
           单击保持「点一下就选等级」的直觉 */
        var wasLong = UI.bindLongPress(b, function () {
          personMenu(b.getAttribute('data-u'));
        });
        b.onclick = function () {
          if (wasLong && wasLong()) return;   // 长按松手带出来的 click：吞掉
          changeLevel(b.getAttribute('data-u'));
        };
      });

      UI.$$('[data-v]', box).forEach(function (b) {
        b.onclick = function () {
          var id = b.getAttribute('data-v');
          var v = null;
          invites.forEach(function (x) { if (String(x.id) === id) v = x; });
          if (v) inviteSheet(v);
        };
      });
    }

    /** 长按某一位协作者：改权限 / 看主页 / 移除 */
    function personMenu(login) {
      if (!isAdmin) return UI.toast(window.I18n.t("只有 Admin 能改权限或移除协作者"));
      if (login === ownerLogin) return UI.toast(window.I18n.t("仓库所有者不能被改权限，也不能被移除"));
      UI.menu(login, [
        { icon: 'shield', label: window.I18n.t("改权限"), key: 'lv' },
        { icon: 'person', label: window.I18n.t("查看他的主页"), key: 'user' },
        '-',
        { icon: 'trash', label: window.I18n.t('移除协作者'), key: 'rm' }
      ]).then(function (k) {
        if (!k) return;
        if (k === 'lv') return changeLevel(login);
        if (k === 'user') return window.Router.go('/' + login);
        if (k === 'rm') return doRemove(login);
      });
    }

    /** 改某人的权限：点人 → 选等级 → 立刻生效 */
    function changeLevel(login) {
      if (!isAdmin) return UI.toast(window.I18n.t("只有 Admin 能改权限"));
      if (login === ownerLogin) return UI.toast(window.I18n.t("仓库所有者的权限不能改"));
      var u = null;
      people.forEach(function (x) { if (x.login === login) u = x; });
      var cur = levelOfUser(u);
      pickLevel(login + window.I18n.t(' 的权限'), cur, function (k) {
        if (k === cur) return;
        UI.loading(true);
        window.API.put('/repos/' + repo.full_name + '/collaborators/' + encodeURIComponent(login),
          { permission: k })
          .then(function () {
            UI.loading(false); UI.toast(window.I18n.t('已改为 ') + levelText(k)); reload();
          })
          .catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t("改权限失败：") + (e.status === 403 ? window.I18n.t('需要 Admin 权限') : e.message));
          });
      });
    }

    /** 某一条待处理邀请：改权限 / 复制链接 / 撤销 */
    function inviteSheet(v) {
      var who = (v.invitee && v.invitee.login) || v.email || window.I18n.t("这条邀请");
      var cur = roleToLevel(v.permissions) || 'pull';
      var link = v.html_url || ('https://github.com/' + repo.full_name + '/invitations');
      var root = document.getElementById('sheet-root');
      UI.sheet({
        title: who + window.I18n.t(" 的邀请"),
        body: '<div class="card" style="padding:12px 14px"><div class="tiny muted">' +
          window.I18n.t("当前：") + U.esc(levelText(cur)) + window.I18n.t("。对方还没接受，可以先改等级再通知他。</div></div>") +
          '<div class="card" style="margin-top:12px">' +
          '<button class="btn block" id="iv-lv"' + (isAdmin ? '' : ' disabled') + '>' +
          window.icon('shield', 15) + window.I18n.t(" 改邀请的权限</button>") +
          '<button class="btn block" id="iv-link">' + window.icon('link', 15) + window.I18n.t(' 复制链接催他</button>') +
          '<button class="btn block danger" id="iv-cancel"' + (isAdmin ? '' : ' disabled') + '>' +
          window.icon('trash', 15) + window.I18n.t(" 撤销邀请</button>") +
          '</div>' +
          (isAdmin ? '' : '<div class="tiny muted" style="padding:0 14px">' +
            window.I18n.t("只有 Admin 能改邀请或撤销。</div>")),
        onMount: function () {
          var lv = root.querySelector('#iv-lv');
          var lk = root.querySelector('#iv-link');
          var cc = root.querySelector('#iv-cancel');
          if (lv && !lv.disabled) lv.onclick = function () {
            UI.closeSheet();
            pickLevel(window.I18n.t('邀请 ') + who + window.I18n.t(' 的权限'), cur, function (k) {
              if (k === cur) return;
              UI.loading(true);
              window.API.patch('/repos/' + repo.full_name + '/invitations/' + v.id,
                { permissions: levelToInvite(k) })
                .then(function () {
                  UI.loading(false); UI.toast(window.I18n.t('已改为 ') + levelText(k)); reload();
                })
                .catch(function (e) {
                  UI.loading(false);
                  UI.toast(window.I18n.t("改邀请失败：") + (e.status === 403 ? window.I18n.t('需要 Admin 权限') : e.message));
                });
            });
          };
          if (lk) lk.onclick = function () {
            UI.closeSheet();
            UI.copy(link, window.I18n.t("邀请链接已复制"));
          };
          if (cc && !cc.disabled) cc.onclick = function () {
            UI.confirm(window.I18n.t("撤销邀请"), window.I18n.t("将撤销发给 ") + who + window.I18n.t(" 的邀请，他点开那个链接会失效。"), window.I18n.t('撤销'), true)
              .then(function (ok) {
                if (!ok) return;
                UI.loading(true);
                window.API.del('/repos/' + repo.full_name + '/invitations/' + v.id)
                  .then(function () { UI.loading(false); UI.toast(window.I18n.t("已撤销")); reload(); })
                  .catch(function (e) {
                    UI.loading(false);
                    UI.toast(window.I18n.t('撤销失败：') + (e.status === 403 ? window.I18n.t('需要 Admin 权限') : e.message));
                  });
              });
          };
        }
      });
    }

    /** 移除协作者：二次确认，说清楚后果 */
    function doRemove(login) {
      UI.confirm(window.I18n.t('移除协作者'),
        window.I18n.t("将移除 ") + login + window.I18n.t("，他立刻失去这个仓库的访问权。他已经 fork 出去的仓库不受影响。"),
        window.I18n.t('移除'), true).then(function (ok) {
        if (!ok) return;
        UI.loading(true);
        window.API.del('/repos/' + repo.full_name + '/collaborators/' + encodeURIComponent(login))
          .then(function () { UI.loading(false); UI.toast(window.I18n.t('已移除 ') + login); reload(); })
          .catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t("移除失败：") + (e.status === 403 ? window.I18n.t('需要 Admin 权限') : e.message));
          });
      });
    }

    /** 邀请：输用户名 → 选等级 → 发。返回里带 id 说明是给组织外的人发了邮件 */
    function doInvite() {
      UI.prompt(window.I18n.t('邀请协作者'), {
        placeholder: window.I18n.t("GitHub 用户名"), ok: window.I18n.t('下一步'),
        desc: window.I18n.t("填对方的 GitHub 用户名。组织内的人点了立刻生效；组织外的人会收到一封邀请邮件。")
      }).then(function (name) {
        name = (name || '').trim();
        if (!name) return;
        if (name === me) return UI.toast(window.I18n.t("不用邀请自己"));
        if (name === ownerLogin) return UI.toast(window.I18n.t("对方就是仓库所有者"));
        pickLevel(window.I18n.t('邀请 ') + name + window.I18n.t(' 的权限'), 'push', function (k) {
          UI.loading(true);
          window.API.put('/repos/' + repo.full_name + '/collaborators/' + encodeURIComponent(name),
            { permission: k })
            .then(function (r) {
              UI.loading(false);
              var pending = !!(r && r.data && r.data.id);
              UI.toast(pending
                ? window.I18n.t("邀请已发出，等 ") + name + window.I18n.t(" 接受（") + levelText(k) + '）'
                : window.I18n.t("已把 ") + name + window.I18n.t(" 加为协作者（") + levelText(k) + '）');
              reload();
            })
            .catch(function (e) {
              UI.loading(false);
              UI.toast(window.I18n.t("邀请失败：") + (e.status === 404 ? window.I18n.t("找不到这个用户")
                : e.status === 403 ? window.I18n.t('需要 Admin 权限') : e.message));
            });
        });
      });
    }

    function reload() {
      UI.loading(true);
      Promise.all([
        myLevel(repo),
        window.API.get('/repos/' + repo.full_name + '/collaborators',
          { per_page: 100, affiliation: 'all' }).catch(function () { return { data: null }; }),
        window.API.get('/repos/' + repo.full_name + '/invitations', { per_page: 100 })
          .catch(function () { return { data: null }; })
      ]).then(function (rs) {
        UI.loading(false);
        mine = rs[0];
        isAdmin = mine === 'admin';
        people = (rs[1] && rs[1].data) || [];
        invites = (rs[2] && rs[2].data) || [];
        /* 列表取不回来通常是权限不够（要 push 以上），不是接口坏了 ——
           按「没有」处理并说一句，比甩一个红字错误框体面 */
        listErr = (rs[1] && rs[1].data) ? '' : window.I18n.t("没有查看协作者列表的权限（需要 Write 以上）。");
        invErr = (rs[2] && rs[2].data) ? '' : window.I18n.t("没有查看邀请的权限（需要 Admin）。");
        draw();
      });
    }

    box.innerHTML = '<div id="cbwait">' + UI.skeleton(3) + '</div>';
    reload();
  }

})();
