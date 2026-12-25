/* ============================================================
 * page-user.js — 用户/组织主页、我的、Gist、设置
 * ============================================================ */
(function () {
  'use strict';
  var U = window.Util, UI = window.UI, P = (window.Pages = window.Pages || {});
  /* 界面文案查表。刻意不叫 t —— 本文件里多处有局部的 t（时间戳、事件 target、
     页签对象），真叫 t 会被它们遮蔽，查表变成 undefined。
     I18n 没加载时原样返回 key，界面退化成 key 名而不是崩。 */
  function L(key) {
    try { return (window.t && typeof window.t === 'function') ? window.t(key) : key; }
    catch (e) {
     return key; }
  }

  /* ---------- 资料卡上那几个「点一下复制」的零件 ----------
     两处资料卡（看别人的 P.user 公共头、看自己的 P.profile 头）以前各写一遍
     ID 复制，onclick 也是各挂一次；现在统一由这里出 HTML、统一由 bindCopyBits 挂事件。
     主页地址（u.html_url）同理：用户名右边一个小复制按钮，省得进菜单翻。 */
  function homeUrl(u) {
    var v = (u && u.html_url) || '';
    if (!v && u && u.login) v = 'https://github.com/' + u.login;
    return v || '';
  }

  /** 资料卡上的「仓库」数：/user 会带 total_private_repos，别只数公开的 */
  function repoCount(u) {
    return (u.public_repos || 0) + (u.total_private_repos || 0);
  }

  /**
   * Gist 总数：公开 + 私密。
   *
   * 以前两处资料卡都只数 `public_gists`，于是「我的」页面上，一个只放了
   * secret gist 的账号显示 0 —— 而我的 Gist 列表里明明列着东西。
   * 私密数只有 `/user` 会给（`private_gists`），别人主页拿到的是 0，
   * 所以同一个函数对两边都成立：公开部分照旧，私密部分有就加。
   */
  function gistCount(u) {
    return (u.public_gists || 0) + (u.private_gists || 0);
  }

  /** 用户名 + 右边一个「复制主页地址」小按钮 */
  function nameCell(u, label) {
    var url = homeUrl(u);
    return '<div class="profile-name"><span class="pn-text">' + U.esc(label) + '</span>' +
      (url ? '<button class="pn-copy" data-copy-url="' + U.esc(url) + '"' +
        ' title="' + U.esc(L('复制主页地址')) + '" aria-label="' + U.esc(L('复制主页地址')) + '">' +
        window.icon('copy', 12) + '</button>' : '') +
      '</div>';
  }

  /** @login 下面那行数字 ID，点一下复制（9 位数手抄太容易错） */
  function idChip(u) {
    if (!u || !u.id) return '';
    return '<div class="profile-id" data-copy-id="' + U.esc(String(u.id)) + '">' +
      window.icon('copy', 12) + '<span>ID ' + U.esc(String(u.id)) + '</span></div>';
  }

  /** 给一块刚渲染完的资料卡挂上复制事件（ID / 主页地址） */
  function bindCopyBits(host) {
    UI.$$('[data-copy-id]', host).forEach(function (el) {
      el.onclick = function () {
        var v = el.getAttribute('data-copy-id') || '';
        if (v) UI.copy(v, L('已复制 ID'));
      };
    });
    UI.$$('[data-copy-url]', host).forEach(function (el) {
      el.onclick = function () {
        var v = el.getAttribute('data-copy-url') || '';
        if (v) UI.copy(v, L('已复制主页地址'));
      };
    });
  }

  var USER_TABS = [
    { key: 'overview', label: window.I18n.t("概览") }, { key: 'repos', label: window.I18n.t('仓库') },
    { key: 'stars', label: 'Star' }, { key: 'gists', label: 'Gist' },
    { key: 'activity', label: window.I18n.t("动态") }, { key: 'followers', label: window.I18n.t('粉丝') },
    { key: 'following', label: window.I18n.t('关注') }, { key: 'orgs', label: window.I18n.t('组织') }
  ];

  /* ============ 用户 / 组织 ============ */
  P.user = {
    title: function (ctx) { return ctx.login; },
    render: function (ctx, host) {
      var login = ctx.login;
      var tab = ctx.query.tab || 'overview';
      host.innerHTML = '<div class="card flat" style="border:0">' + UI.skeleton(3) + '</div>';
      // 渲染纪元：响应比返回键慢时页面已换人，整份丢弃 —— 回调里还会改顶栏
      // 标题，过期时同样不能放行（见 Router.render 里 viewEpoch 的注释）。
      var epoch = window.Router.viewEpoch;

      return window.API.get('/users/' + login, null, { cache: 60000 }).then(function (r) {
        if (epoch !== window.Router.viewEpoch) return;
        var u = r.data;
        // 响应体丢了就别往下走：下面每一行都在读 u.login/u.type，null 进来必崩
        if (!u || typeof u !== 'object') {
          host.innerHTML = UI.errorBox(new Error(window.I18n.t('用户信息读取失败')));
          return;
        }
        var isMe = window.Session.user && window.Session.user.login === login;
        window.App.title(login, u.type === 'Organization' ? window.I18n.t('组织') : (u.name || window.I18n.t('用户')));

        /* 看自己（登录账号）时只摆「这一档要看的东西」：不铺头像、简介、公司/地点、
           加入时间、关注按钮、Star 计数这一整块资料卡 —— 那是看别人主页时才需要的
           信息，自己看自己纯属挡路。资料卡与 tab 条因此拆成两段，由 isMe 决定拼哪几段。 */
        var headHtml = '<div class="profile-head">' +
          '<div class="profile-top">' + UI.avatar(login, u.avatar_url, 80) +
          '<div class="grow">' + nameCell(u, u.name || login) +
          '<div class="profile-login">@' + U.esc(login) + (u.type === 'Organization' ? ' · 组织' : '') + '</div>' +
          /*
            账号数字 ID —— 放在 @login 正下方。
            u.id 是 GitHub 的数字 ID：改用户名、改昵称、改头像都不变，
            只有这个号永远是这个号。@login 会变（改名后旧链接就断了），
            所以认人认 ID 才稳。
            组织也有 id，一并显示（组织账号同样会改名）。
          */
          idChip(u) +
          '</div></div>' +
          (u.bio ? '<div class="profile-bio">' + U.esc(u.bio) + '</div>' : '') +
          '<div class="profile-meta">' +
          (u.company ? '<span>' + window.icon('organization', 14) + U.esc(u.company) + '</span>' : '') +
          (u.location ? '<span>' + window.icon('globe', 14) + U.esc(u.location) + '</span>' : '') +
          (u.email ? '<span>' + window.icon('mail', 14) + U.esc(u.email) + '</span>' : '') +
          (u.blog ? '<span>' + window.icon('link', 14) + '<a href="' + U.esc(u.blog) + '" target="_blank">' + U.esc(u.blog.replace(/^https?:\/\//, '')) + '</a></span>' : '') +
          (u.created_at ? '<span>' + window.icon('clock', 14) + window.I18n.t("加入于 ") + U.date(u.created_at) + '</span>' : '') +
          '</div>' +
          '<div class="stat-row">' +
          '<a href="#/' + U.esc(login) + '?tab=repos"><b>' + U.num(repoCount(u)) + '</b>' + window.I18n.t('仓库') + '</a>' +
          (u.type === 'Organization'
            ? '<a href="#/' + U.esc(login) + '?tab=followers"><b>' + U.num(u.followers) + '</b>成员</a>'
            : '<a href="#/' + U.esc(login) + '?tab=followers"><b>' + U.num(u.followers) + '</b>粉丝</a>' +
              '<a href="#/' + U.esc(login) + '?tab=following"><b>' + U.num(u.following) + '</b>关注</a>') +
          '<a href="#/' + U.esc(login) + '?tab=stars"><b id="starcount">—</b>Star</a>' +
          '<a href="#/' + U.esc(login) + '?tab=gists"><b>' + U.num(gistCount(u)) + '</b>Gist</a>' +
          '</div>' +
          /* 这段（资料卡）只在看别人时才拼出来；「编辑资料」入口在自己名下移到右上角菜单 */
          (u.type !== 'Organization' ? '<button class="btn block mt12" id="follow">' + window.icon('person', 14) + '<span id="ftxt">' + window.I18n.t('关注') + '</span></button>' : '') +
          '</div>';
        var tabsHtml = '<div class="tabs" id="utabs">' + USER_TABS.filter(function (t) {
            return !(u.type === 'Organization' && (t.key === 'stars' || t.key === 'following' || t.key === 'gists'));
          }).map(function (t) {
            return '<button data-t="' + t.key + '" class="' + (t.key === tab ? 'active' : '') + '">' + t.label + '</button>';
          }).join('') + '</div>';

        /* 这五档（我的仓库 / 我的 Star / 我的组织 / 粉丝 / 关注）都是从「我的」页
           并列点进来的列表：进去只看这一份，头上不必再顶一排八个 tab（两层入口叠着）。
           所以自己名下这五档不画 tab 条，标题也换成档名；返回一步就回「我的」。 */
        var STRIP_TABS = { repos: '我的仓库', stars: '我的 Star', orgs: '我的组织', followers: '我的粉丝', following: '我的关注' };
        var stripTab = isMe ? (STRIP_TABS[tab] || '') : '';
        if (stripTab) window.App.title(window.I18n.t(stripTab), '');
        host.innerHTML = (isMe ? '' : headHtml) + (stripTab ? '' : tabsHtml) +
          '<div id="ubody">' + UI.skeleton(4) + '</div>';

        UI.$$('#utabs button', host).forEach(function (b) {
          /* 八个 tab 是同一页的切档，不是往里走一层：replace 掉当前这条历史，
             否则切几次再按返回就得把几档倒着走一遍（与我的议题/我的 Gist 一致）。 */
          b.onclick = function () { window.Router.replace('/' + login + '?tab=' + b.getAttribute('data-t')); };
        });

        // Star 总数：/users/{login} 不返回，需异步统计（取第一页的 Link 尾页，最多 4 页兜底）
        starCount(login).then(function (n) {
          var el = UI.$('#starcount', host);
          if (el) el.textContent = n === null ? '—' : U.num(n);
        });

        bindCopyBits(host);
        var fb = UI.$('#follow', host);
        if (fb) {
          if (window.Session.isLogin) {
            window.API.get('/user/following/' + login, null, { cache: 0 }).then(function () {
              UI.$('#ftxt', host).textContent = window.I18n.t('已关注'); UI.$('#ftxt', host).dataset.on = '1';
            }).catch(function () {});
          }
          fb.onclick = function () {
            if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
            var txt = UI.$('#ftxt', host);
            var following = txt.dataset.on === '1';
            var call = following ? window.API.del('/user/following/' + login) : window.API.put('/user/following/' + login, {});
            call.then(function () {
              txt.dataset.on = following ? '0' : '1';
              txt.textContent = following ? window.I18n.t('关注') : window.I18n.t('已关注');
              UI.toast(following ? window.I18n.t('已取消关注') : window.I18n.t("已关注 ") + login);
            }).catch(function (e) { UI.toast(window.I18n.t('操作失败：') + e.message); });
          };
        }
        renderUserTab(tab, u, UI.$('#ubody', host));
      }).catch(function (e) {
        if (epoch !== window.Router.viewEpoch) return;
        host.innerHTML = UI.errorBox(e);
      });
    }
  };

  function renderUserTab(tab, u, box) {
    var login = u.login;
    var isOrg = u.type === 'Organization';
    var isMe = !!(window.Session.user && login === window.Session.user.login);
    /* 自己名下：每一档都套同一个列表面板（UI.listPanel）—— 搜索框、骨架、空态
       由框架统一出，各列表只负责把行画回来。
       仓库与 Star 两档自带排序/搜索（含服务端筛选），不再叠一个搜索框；
       概览是两段摘要，没有行可筛，也不给。 */
    var panel = null;
    if (isMe) {
      var canFilter = tab === 'gists' || tab === 'followers' || tab === 'following' ||
        tab === 'orgs' || tab === 'activity';
      panel = UI.listPanel(box, {
        id: 'ut-' + tab,
        search: canFilter ? window.I18n.t('筛选列表') : null,
        tip: window.I18n.t('没有匹配的条目'),
        skeleton: 4
      });
      box = panel.body;
    }
    switch (tab) {
      /* ⚠️ 这两个接口不是一回事，混用就会「我的仓库列表里看不到私有仓库」：
       *   /users/:login/repos  —— 只看得到**公开**仓库，哪怕这个人就是你自己、
       *                          令牌也带着 repo 权限，私有的一样拿不到
       *   /user/repos          —— 看「我」的仓库，默认公开 + 私有都有
       * 所以自己看自己时走后者，并显式带上 visibility=all（不给的话，
       * 一旦以后加了 affiliation 之类的筛选条件，私有仓库又会悄悄消失）。 */
      case 'repos': {
        var mine = !!(window.Session.user && login === window.Session.user.login);
        return repoList(mine ? '/user/repos' : '/users/' + login + '/repos',
          { sort: 'pushed', direction: 'desc', per_page: 100, visibility: mine ? 'all' : undefined },
          box, login, true);
      }
      case 'stars': return isOrg ? memberList(login, box, panel) : starList(login, box);
      case 'gists': return gistList('/users/' + login + '/gists', box, panel);
      case 'activity': return activity(login, box, panel);
      case 'followers': return isOrg ? memberList(login, box, panel) : peopleList('/users/' + login + '/followers', box, panel);
      case 'following': return peopleList('/users/' + login + '/following', box, panel);
      case 'orgs': return isOrg ? memberList(login, box, panel) : orgList(login, box, panel);
      default: return overview(u, box);
    }
  }

  /*
    概览页：最近更新的仓库 + 近期动态。

    以前是 Promise.all 两段等齐再画 —— 动态那半边慢一点，仓库列表也得陪着等。
    现在两段各画各的：仓库先到先出，动态到了再补到下面。
  */
  function overview(u, box) {
    var login = u.login;
    box.innerHTML = '<div id="ovrepos">' + UI.skeleton(2) + '</div><div id="ovevs"></div>';

    window.API.get('/users/' + login + '/repos', { sort: 'updated', per_page: 6 }, { cache: 60000 })
      .catch(function () { return { data: [] }; })
      .then(function (r) {
        var repos = (r && r.data) || [];
        var slot = UI.$('#ovrepos', box);
        if (!slot) return;
        if (!repos.length) { slot.innerHTML = ''; return; }
        slot.innerHTML = '<div class="section-title">' + window.icon('repo', 14) + ' 最近更新的仓库' +
          '<button class="btn sm" style="margin-left:auto" data-tab="repos">全部</button></div>' +
          '<div class="list">' + repos.map(window.repoRow).join('') + '</div>';
        window.bindRepoCards(slot);
        var all = UI.$('[data-tab]', slot);
        if (all) all.onclick = function () { window.Router.go('/' + login + '?tab=repos'); };
      });

    window.API.get('/users/' + login + '/events/public', { per_page: 15 }, { cache: 60000 })
      .catch(function () { return { data: [] }; })
      .then(function (r) {
        var evs = (r && r.data) || [];
        var slot = UI.$('#ovevs', box);
        if (!slot || !evs.length) return;
        slot.innerHTML = '<div class="section-title">' + window.icon('rss', 14) + ' 近期动态</div>' +
          '<div class="list">' + evs.slice(0, 8).map(window.renderEvent).join('') + '</div>';
        window.bindHashLinks(slot);
      });
  }

  function repoList(ep, params, box, login, withFilter) {
    var isSelf = !!(window.Session.user && login === window.Session.user.login);
    var newBtn = (isSelf && withFilter) ? '<button class="btn primary sm" id="newrepo" style="flex:none">' +
      window.icon('plus', 14) + window.I18n.t(" 新建</button>") : '';
    box.innerHTML = (withFilter ? '<div class="filterbar">' +
      UI.seg('rseg', [{ key: 'updated', label: window.I18n.t('最近更新') }, { key: 'pushed', label: window.I18n.t('最近推送') }, { key: 'created', label: window.I18n.t('最新创建') }, { key: 'full_name', label: window.I18n.t('名称') }], 'updated') +
      newBtn + '</div><div class="search-bar">' +
      UI.searchBox({ id: 'rf', placeholder: window.I18n.t("筛选仓库…") }) + '</div>' : '') +
      '<div id="rl">' + UI.skeleton(4) + '</div>';
    // 记住当前选的排序：筛选用的是同一个接口，打字时不能把排序键丢掉，
    // 否则选了「名称」再敲一下关键词，列表又跳回默认的「最近更新」
    var curSort = 'updated';
    /* 各仓库的最新版本时间（fetchReleaseTimes 填进来）；
       还没填时 relMetaHtml 什么都不加，卡片照旧显示 updated_at */
    var relTimes = {};

    /**
     * 取数用的排序键。「最近更新」这一档按 pushed 取，而不是 updated：
     * updated_at 改一句描述、被人点个 Star 都会跳，跟「发没发新版」几乎不相关，
     * 用它取回来的这 100 条里大半是噪声。pushed 与发版强相关，而且没发过版的
     * 那些在兜底排序里也天然落在对的位置上。
     */
    function apiSortFor(k) { return k === 'updated' ? 'pushed' : k; }

    function paint(list, q, pending, more) {
      var b = UI.$('#rl', box); if (!b) return;
      /* 发布时间要挨个仓库去问，几十个请求下来要几秒。先按兜底顺序画出来，
         别让人盯着一片空白等 —— 时间补齐后再排一次、重画一次。 */
      var note = pending ? '<div class="fnote">' + window.icon('clock', 12) +
        window.I18n.t("正在读取各仓库的最新版本时间…</div>") : '';
      b.innerHTML = note + (list.length
        /* ⚠️ 不能写成 map(window.repoRow)：map 会送三个参数（元素、下标、数组），
           下标落到 extra 上，第 2 条起就渲染出 1、2、3 */
        ? '<div class="list">' + list.map(function (r) {
          var st = relSortTime(r, relTimes);
          return window.repoRow(r, null, curSort === 'updated'
            ? { time: st ? new Date(st).toISOString() : null, meta: relMetaHtml(r, relTimes, st) }
            : null);
        }).join('') + '</div>'
        : (isSelf ? (q ? UI.empty('repo', window.I18n.t("没有匹配的仓库"), window.I18n.t('换个关键词试试'))
          : UI.empty({
            icon: 'repo', title: '还没有仓库', desc: '创建第一个仓库，开始托管你的代码。',
            actions: '<button class="btn primary mt12" id="newrepo2">' + window.icon('plus', 14) + ' 新建仓库</button>'
          }))
          : UI.empty('repo', window.I18n.t("没有仓库"), '')));
      /* 流式尾行：还有下一页没回来就挂一行「正在读取…」，回来即摘掉。
         不想让它混进列表里被当成一条仓库，所以放在 .list 之外。 */
      if (more) {
        b.insertAdjacentHTML('beforeend', '<div class="stream-foot">' + window.I18n.t('正在读取…') + '</div>');
      }
      /* 这一块是原地重画的，不走 Router —— 不打招呼的话翻译要等
       * MutationObserver 那一拍才发现列表换了（详见 ui.js 的 noticeRefresh）。 */
      if (window.UI) UI.noticeRefresh(b);
      window.bindRepoCards(b);
      bindNewRepo(box);
    }

    /*
      仓库列表的取数：**流式 + 翻页**。

      以前是「一次 per_page=100、等齐再画」：仓库超过 100 个的人永远只看得到
      前 100 个，而且首屏要等整包回来。现在一页 100 条、最多 5 页，
      来一页画一页，底部挂「正在读取…」直到最后一页。
    */
    var reqSeq = 0;
    var load = function (sort, q) {
      if (sort) curSort = sort;
      var p = Object.assign({}, params);
      p.sort = apiSortFor(curSort);
      /* ⚠️ direction 不传就是 asc：GitHub 的 sort 参数默认升序，
         于是「最近更新」会变成「最久没动的排最前」——看着就是排序坏了。
         除了按名称（正序才符合直觉）之外一律要降序。 */
      p.direction = curSort === 'full_name' ? 'asc' : 'desc';
      var low = (q || '').toLowerCase();
      function keep(all) {
        if (!low) return all.slice();
        return all.filter(function (x) {
          return (x.full_name || '').toLowerCase().indexOf(low) >= 0 ||
            (x.description || '').toLowerCase().indexOf(low) >= 0;
        });
      }
      var mine = ++reqSeq;   // 换排序 / 打字都会重新发，旧请求回来不再画
      return window.API.paged(ep, p, 5, { cache: 60000 }, function (all, done) {
        if (mine !== reqSeq) return;
        if (!document.body.contains(box)) return;
        paint(keep(all), q, false, !done);
      }).then(function (r) {
        if (mine !== reqSeq) return;
        var list = keep((r && r.data) || []);
        /* 先按兜底顺序画出来，别让人盯着一片空白等发布时间问完 */
        paint(list, q, curSort === 'updated' && !!list.length, false);
        if (curSort !== 'updated' || !list.length) return;
        return fetchReleaseTimes(list.map(function (x) { return x.full_name; }), function (times) {
          if (mine !== reqSeq) return;
          relTimes = times;
          list.sort(function (a, b) { return relSortTime(b, times) - relSortTime(a, times); });
          paint(list, q, false, false);
        });
      }).catch(function (e) {
        if (mine !== reqSeq) return;
        var b3 = UI.$('#rl', box); if (b3) b3.innerHTML = UI.errorBox(e);
      });
    };
    UI.$$('#rseg button', box).forEach(function (b2) {
      b2.onclick = function () {
        UI.$$('#rseg button', box).forEach(function (x) { x.classList.remove('active'); });
        b2.classList.add('active');
        load(b2.getAttribute('data-v'), (UI.$('#rf', box) || {}).value);
      };
    });
    /* 输入 → 300ms 后重取；点清除 → 立刻按空关键词重取一次（不等节流） */
    var redo = U.debounce(function () { load(null, sfValue()); }, 300);
    function sfValue() { var e = UI.$('#rf', box); return e ? e.value.trim() : ''; }
    UI.onSearch(box, 'rf', { input: function () { redo(); }, clear: function () { load(null, ''); } });
    bindNewRepo(box);
    return load();
  }

  /* ============================================================
   * 「更新」= 发过新版本，而不是「仓库被人动过」
   *
   * GitHub 的 updated_at 什么都记：改一句描述、被人点个 Star、加个 topic
   * 都算「更新」。于是「最近更新」这一档里常年飘着一批根本没有新版本的仓库，
   * 真正刚发版的反而被挤到后面。对拿这个 App 看应用更新的人来说，这不是
   * 显示问题，是排序本身排错了对象。
   *
   * 所以这里给每个仓库问一次「你最新的 Release 是什么时候」：
   *   发过版   → 取 max(published_at, 资产里最新的 updated_at)
   *              （发版之后又补传 / 换过包，以包文件的时间为准）
   *   没发过版 → 退回最后一次推代码的时间（pushed_at）
   * 两者混在同一个序列里从新到旧排。
   * ============================================================ */
  var REL_TTL = 10 * 60 * 1000;   // 一份发布时间认 10 分钟
  /* 一次最多问这么多条。以前跟 /starred 的一页（100 条）对齐；现在列表会翻页
     拉全部，这里也相应放宽 —— 否则后几十条 times 里没键、只能退回 pushed_at，
     跟前一批用的不是同一把尺子，排出来就是两截拼起来的。 */
  var REL_MAX = 200;
  var REL_BATCH = 40;             // 一条 GraphQL 里塞多少个仓库

  var REL_CACHE_KEY = 'reltimes_v1';

  function loadRelCache() {
    try { return window.Store.getJSON(REL_CACHE_KEY, {}) || {}; } catch (e) {
     return {}; }
  }

  /** 单个仓库的最新版本时间；没发过版 / 查不动都返回 null（调用方退回 pushed_at） */
  function fetchReleaseTime(full) {
    /* 用 /releases/latest：官方专门给「最新正式版」的端点，返回一个对象，
       不像 /releases?per_page=1 那样裹在数组里（预发布/草稿的排序差异也由
       服务端按官方口径算好了）。没发过版时它返回 404，正好落到下面的 catch。 */
    return window.API.get('/repos/' + full + '/releases/latest', null, { cache: 60000 })
      .then(function (r) {
        var rel = r.data;
        if (!rel || !rel.tag_name) return null;
        var best = Date.parse(rel.published_at || rel.created_at || '') || 0;
        var assets = rel.assets || [];
        for (var i = 0; i < assets.length; i++) {
          var a = Date.parse(assets[i].updated_at || assets[i].created_at || '') || 0;
          if (a > best) best = a;
        }
        return best || null;
      })
      .catch(function () { return null; });
  }

  /**
   * 批量取发布时间。缓存里还新鲜的直接用，没问过的并发去问，问完回调一次。
   * 缓存里存 null 也是有意义的 —— 表示「问过了，它确实没发过版」，
   * 下次不必再为它发一次请求。
   */
  function fetchReleaseTimes(fulls, onDone) {
    var cache = loadRelCache();
    var times = {};
    var missing = [];
    fulls.forEach(function (f) {
      var c = cache[f];
      if (c && Date.now() - (c.at || 0) < REL_TTL) times[f] = c.t;
      else if (missing.indexOf(f) < 0) missing.push(f);
    });
    if (!missing.length) { if (onDone) onDone(times); return Promise.resolve(times); }

    var todo = missing.slice(0, REL_MAX);
    /* 一次 GraphQL 拿一批，而不是每个仓库各发一次 REST。
       以前 100 个 Star 就是 100 次 /releases/latest，限流额度全喂给这一列了。
       用 latestRelease 字段：官方就是按「最新正式版」算的，和以前的端点同口径。 */
    return fetchReleaseTimesBatched(todo).then(function (got) {
      Object.keys(got).forEach(function (f) {
        times[f] = got[f];
        cache[f] = { t: got[f], at: Date.now() };
      });
      saveRelCache(cache);
      if (onDone) onDone(times);
      return times;
    });
  }

  /**
   * 批量取「最新正式版时间」：一条 GraphQL 查询用别名塞进 REL_BATCH 个仓库。
   * GraphQL 不可用（老令牌 / 接口变动）就退回逐仓库 REST，宁可慢也别留空。
   * @returns {Promise<Object>} { full_name: ms|null }
   */
  function fetchReleaseTimesBatched(fulls) {
    var out = {};
    var chunks = [];
    for (var i = 0; i < fulls.length; i += REL_BATCH) chunks.push(fulls.slice(i, i + REL_BATCH));

    return chunks.reduce(function (chain, chunk) {
      return chain.then(function () {
        var parts = [];
        chunk.forEach(function (f, idx) {
          var sp = String(f || '').split('/');
          if (sp.length !== 2 || !sp[0] || !sp[1]) return;
          /* owner/name 只允许字母数字与 . _ -，直接内联是安全的；稳妥起见仍转义引号 */
          var o = sp[0].replace(/["\\]/g, '');
          var n = sp[1].replace(/["\\]/g, '');
          parts.push('r' + idx + ':repository(owner:"' + o + '",name:"' + n + '")' +
            '{nameWithOwner latestRelease{publishedAt createdAt}}');
        });
        if (!parts.length) return Promise.resolve();

        return window.API.graphql('query{' + parts.join(' ') + '}').then(function (d) {
          chunk.forEach(function (f, idx) {
            var node = d && d['r' + idx];
            var rel = node && node.latestRelease;
            out[f] = rel ? (Date.parse(rel.publishedAt || rel.createdAt || '') || null) : null;
          });
        }).catch(function () {
          /* 退路：逐仓库 REST（串行，量不大时够用） */
          return chunk.reduce(function (c2, f) {
            return c2.then(function () {
              return fetchReleaseTime(f).then(function (t) { out[f] = t; });
            });
          }, Promise.resolve());
        });
      });
    }, Promise.resolve()).then(function () { return out; });
  }

  function saveRelCache(c) {
    try { window.Store.setJSON(REL_CACHE_KEY, c); } catch (e) {
    }
  }

  /** 毫秒。times 里存的是数字，字段里是 ISO 串，两种都得认 */
  function msOf(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    var n = Date.parse(v || '');
    return isNaN(n) ? 0 : n;
  }

  /**
   * 参与排序、并且**就显示在卡片上**的那个时间：取「最近那一次动静」。
   *
   * ⚠️ 改回去之前先看完这段 —— 这是「停留几秒后排序错乱」的根因。
   *
   * 以前的写法是「发过版就用版本时间，没发过版才退回 pushed_at」：
   *   1. 两个含义不同的时间硬混在一列里排。发过版的（版本时间常常是去年、
   *      前年）整片沉到底下，没发过版的（用 pushed_at，常常是几天前）整片
   *      浮在上面，中间那条界线上下完全接不上；
   *   2. 更糟的是卡片上那串时间是 repoRow 里写死的 updated_at —— 跟排序
   *      用的根本不是一个字段。于是从上往下扫会看到
   *      「3天前、1周前、2天前……突然跳到 150天前、120天前」；
   *   3. 发布时间还缓存 10 分钟，所以重新进页面连「刚打开是对的」这一步都没
   *      了，一进来就是乱的。
   *
   * 现在改成 排序键 = 显示的时间 = max(发布时间, 最近推代码时间)：
   *   - 必然单调：显示的那串就是排序用的那串，往下扫只会越来越旧；
   *   - 兜底一致：还没查到发布时间时就是 pushed_at，跟一进页面的顺序完全
   *     相同 —— 不会再出现「先是好的、几秒后乱掉」那种跳变；
   *   - 发版依然算数：只有当发版比最近一次推代码还新时，它才把这行往上提
   *     （发完版又补传 / 换过包的就是这种）。
   */
  function relSortTime(r, times) {
    var base = msOf(r.pushed_at) || msOf(r.updated_at);
    var rel = msOf(times && times[r.full_name]);
    return rel > base ? rel : base;
  }

  /**
   * 卡片上那串「什么时候更新」。
   *
   * 排序改按版本时间之后，显示也必须跟着换成版本时间 —— 否则排序是单调的、
   * 屏幕上那串 updated_at 却不是，看着还是「排序坏了」（值和显示对不上
   * 这个坑，这列表已经踩过一次：服务端按 pushed_at 排、卡片显示 updated_at）。
   *
   * 还没查到（times 里没这个键）就什么都不加：这时列表用的是兜底顺序，
   * 卡片上原本那串 updated_at 反而是对的。查到了但没发过版，标「无发布」。
   */
  function relMetaHtml(r, times, sortVal) {
    if (!times || !Object.prototype.hasOwnProperty.call(times, r.full_name)) return '';
    var t = times[r.full_name];
    if (!t) return '<span class="muted">' + window.icon('tag', 12) + '无发布</span>';
    /* 版本时间比最近一次推代码还老 → 不挂这个角标。这一行的位置已经由那串
       「x 天前」说明了，旁边再来一个「新版 2 年前」，看着就像顺序又乱了。 */
    if (sortVal && t < sortVal) return '';
    return '<span>' + window.icon('tag', 12) + window.I18n.t("新版 ") + U.timeAgo(new Date(t).toISOString()) + '</span>';
  }

  /**
   * 「我的 Star」列表（议题 #3）。
   *
   * 需求原文：star 需要「我的列表」，并且能按 Star 添加时间 / 更新时间 /
   * Star 数量排序，最好还有收藏夹。
   *
   * 实现要点：
   *  - Star 时间从小到大（早 Star 的在前），最近更新从大到小（刚有动静的在前）；
   *  - Star 时间 / 最近更新两档交给服务端取数：/starred 的 sort=created 是
   *    「按 Star 时间」，sort=updated 是「按仓库最近有动静的时间」；
   *    ⚠️ /starred 没有 sort=pushed（那是 /repos 的参数），写了会被服务端忽略；
   *  - 列表会翻页拉全部（见 fetchAll / MAX_PAGES），不再只显示前 100 条；
   *  - 「Star 数」GitHub 不提供服务端排序，全部取回后在本地排；
   *  - 最近更新这一档，排序键和卡片上显示的时间必须是同一个（relSortTime），
   *    并且取 max(发布时间, pushed_at)：服务端按 pushed_at 取、卡片写死
   *    updated_at 那套，两者常常不一致，就是「26天前 排在 14天前 前面」；
   *  - 用 Accept: application/vnd.github.star+json 换取 starred_at，
   *    这样每条目能显示「Star 于 x 天前」——不加这个头拿不到 Star 时间；
   *  - 收藏夹是本地的（Store），不占用 GitHub 的 list，也不发请求。
   */
  /* ================= 我的 Star：仓库 / Gist 两档 ================= */
  /**
   * 自己名下这一档拆成两页：**仓库**和 **Gist**。
   *
   * 版面从上到下就三样，顺序是用户定的：
   *   1. 筛选框（两档**共用**一个 —— 换档不清空输入，这是重点）
   *   2. 仓库 / Gist 切换条（两格平分整行）
   *   3. 对应内容（仓库那档还有自己的排序与收藏夹）
   *
   * 以前是「每档各带一个搜索框」，切档等于换一个空框 —— 刚输的关键词白输了，
   * 还得再打一遍。现在关键词归外层，两个 pane 都只读它。
   *
   * 为什么只在自己名下拆：`/users/{login}/starred` 是公开的，别人的 Star 仓库
   * 看得见；但「别人 Star 的 Gist」GitHub 没有公开接口（/gists/starred 只认
   * 当前令牌的属主），硬拆出一个空的第二页比不拆更糟。
   *
   * 切档不写历史：这是同一页的切档（和 #utabs 一个道理），写历史的话按几次返回
   * 得把两档倒着走一遍。Gist 那一页懒加载 —— 不点就不发请求。
   */
  function starList(login, box) {
    var isMe = !!(window.Session.user && login === window.Session.user.login);
    /* 别人的 Star 页没有 Gist 档（见上），但也给一个筛选框 —— 那一档原来就自带 */
    if (!isMe) return starRepoList(login, box, {});

    box.innerHTML =
      '<div class="search-bar">' +
        UI.searchBox({ id: 'starkw', placeholder: window.I18n.t("筛选 Star 的仓库和 Gist…") }) +
      '</div>' +
      '<div class="tabs-pad">' +
      UI.pairTabs('starked', [
        { key: 'repos', label: window.I18n.t('仓库') },
        { key: 'gists', label: 'Gist' }
      ], 'repos') + '</div>' +
      '<div id="starrepos"></div><div id="stargists" hidden></div>';

    var paneR = UI.$('#starrepos', box), paneG = UI.$('#stargists', box);
    var kw = '';
    /* 两个 pane 各自把自己的「重画」注册进来：关键词一变就两边都重筛一遍，
       这样切到另一档时看到的是同样筛过的结果，不用再输一次。 */
    var applyR = null, applyG = null;
    var opts = function () {
      return {
        kw: function () { return kw; },
        bind: function (fn, which) { if (which === 'g') applyG = fn; else applyR = fn; }
      };
    };
    starRepoList(login, paneR, opts());
    UI.onSearch(box, 'starkw', {
      input: function (v) { kw = (v || '').trim().toLowerCase(); if (applyR) applyR(); if (applyG) applyG(); },
      clear: function () { kw = ''; if (applyR) applyR(); if (applyG) applyG(); }
    });

    var loadedG = false;
    UI.$$('#starked button', box).forEach(function (b) {
      b.onclick = function () {
        if (b.classList.contains('active')) return;
        var k = b.getAttribute('data-v');
        UI.$$('#starked button', box).forEach(function (x) { x.classList.toggle('active', x === b); });
        paneR.hidden = k !== 'repos';
        paneG.hidden = k !== 'gists';
        if (k === 'gists' && !loadedG) {
          loadedG = true;
          var o = opts(); o.bind = function (fn) { applyG = fn; };
          starGistList(paneG, o);
        }
      };
    });
  }

  /**
   * 我 Star 的 Gist：/gists/starred（要令牌，翻页到底）。
   *
   * 行用 gistRow —— 和「我的 Gist」长得一样，长按同样出 gistMenu：
   * 在 Star 列表里想取消 Star / 复制直链，不该逼人先点进详情页。
   *
   * 筛选框由外层出（和仓库档共用一个），这里只负责「按当前关键词筛自己这批」。
   */
  function starGistList(box, opts) {
    opts = opts || {};
    var st = UI.listState(box);
    box.innerHTML = '<div id="sgl">' + UI.skeleton(4) + '</div>';
    var lb = UI.$('#sgl', box);
    var cached = [];
    function applyKw() {
      var kw = opts.kw ? opts.kw() : '';
      UI.filterRows(lb, kw, window.I18n.t('没有匹配的条目'), '.list .list-row');
    }
    function paint() {
      if (!lb) return;
      if (!cached.length) {
        lb.innerHTML = UI.empty('code-square', window.I18n.t("还没有 Star 过 Gist"),
          window.I18n.t("在 Gist 详情页点 Star，它就会出现在这里"));
        return;
      }
      lb.innerHTML = '<div class="list">' + cached.map(function (g, gi) {
        return gistRow(g, { gi: gi });
      }).join('') + '</div>';
      /* 长按出 gistMenu：在 Star 列表里想取消 Star / 复制直链，
         不该逼人先点进详情页。松手带出的合成 click 要吞掉，否则 data-go 会跳页。 */
      if (window.UI && UI.bindLongPress) {
        UI.$$('.list .list-row', lb).forEach(function (el) {
          var g = cached[Number(el.getAttribute('data-gi'))];
          if (!g) return;
          var wasLong = UI.bindLongPress(el, function () { gistMenu(g); }, 550);
          el.addEventListener('click', function (ev) {
            if (wasLong()) { ev.stopPropagation(); ev.preventDefault(); }
          });
        });
      }
      /* 进来时外层可能已经输了关键词（先点 Gist 再去输，或反过来），补筛一次 */
      applyKw();
    }
    if (opts.bind) opts.bind(applyKw, 'g');
    return window.API.paged('/gists/starred', { per_page: 100 }, 5, { cache: 30000 }, function (all) {
      cached = all;
      if (document.body.contains(box)) paint();
    }).then(function (r) {
      cached = (r && r.data) || [];
      if (document.body.contains(box)) paint();
    }).catch(function (e) {
      if (document.body.contains(box)) st.error(e);
    });
  }

  /**
   * Star 的仓库列表。
   *
   * opts（可省）：
   *   opts.kw()        —— 当前筛选关键词（外层那一只搜索框，两个档共用）
   *   opts.bind(fn)    —— 把「按最新关键词重筛一次」交出去，外层输入时调它
   *
   * 不传 opts 时（别人的 Star 页）自己带一个搜索框 —— 那一页没有 Gist 档，
   * 用不着共用。
   */
  function starRepoList(login, box, opts) {
    opts = opts || {};
    /* 默认落在「最近更新」：来这一页的人是想看「我关注的那些东西哪个出新版本了」，
       不是想回忆自己最早 star 了谁。 */
    var sortKey = 'updated';
    var onlyFav = false;
    var ownKw = '';             // 只有不共用搜索框时才会用到
    var raw = [];
    // raw 现在是按哪个取数键拿回来的 —— 见 loadOrderFor() 里的说明
    var loaded = null;
    /* 各仓库的最新版本时间，由 fetchReleaseTimes 填进来；
       没填之前 relSortTime 会退回 pushed_at，所以列表始终有一份可用的顺序 */
    var relTimes = {};

    /* 收藏夹里当前选中的隔层（列表）id：'' = 全部收藏 */
    var curList = '';
    /* 「已 Star 但没进任何收藏夹」这一组是不是已经看过一眼了。
       只在刚进页面后自动切一次，之后用户自己把开关关掉就按他的意思来。 */
    var autoFavDone = false;

    box.innerHTML =
      '<div class="filterbar">' +
        UI.seg('sseg', [
          { key: 'updated', label: window.I18n.t('最近更新') },
          { key: 'created', label: window.I18n.t("最近 Star") },
          { key: 'count', label: window.I18n.t('Star 数') }
        ], 'updated') +
        /* 只有一个按钮，两档互补：
             亮 = 收进收藏夹的那些（「全部收藏」，点某个列表名可再收窄）
             灭 = 已 Star 但一个收藏夹都没进的（待归类的那些）
           「全部 Star」这一档不再单列 —— 灭着的时候本来也不该是「全部」，
           那样会和亮着的那档重叠一大半，看的人分不清自己在看什么。 */
        UI.seg('fseg', [{ key: 'fav', label: window.I18n.t('全部收藏') }], '') +
      '</div>' +
      /* 收藏夹里的分类隔层：切到「收藏夹」才出现（apply 里控制显隐）。
         全部收藏 / 各列表 / ＋新建，一排横滑 chips，样式全部复用 app.css。 */
      '<div class="chips" id="fav-chips" hidden></div>' +
      /* 共用那只搜索框在 starList 里；别人的 Star 页没有外层的，才自己出一个 */
      (opts.kw ? '' : '<div class="search-bar">' + UI.searchBox({ id: 'sf', placeholder: window.I18n.t("筛选 Star 的仓库…") }) + '</div>') +
      '<div id="sl">' + UI.skeleton(4) + '</div>';

    /* 关键词只有一个来源：外层给的就读外层，没给就读自己那只框 */
    function kwNow() {
      if (opts.kw) return (opts.kw() || '').toLowerCase();
      return ownKw;
    }

    /**
     * 一个仓库算不算「已收藏」：收藏名单里有它，或者它在任意一个列表里。
     *
     * 以前只查收藏名单（fav_stars），于是从官网同步下来的列表、或者通过
     * 「加入列表」刚加进去的仓库，在收藏夹里显示成「收藏」—— 明明就在
     * 收藏夹里躺着，按钮却让人再去收藏一次。列表成员就是收藏，没别的定义。
     *
     * 列表成员摊平成一张表，每行都去 Store 里 find 一遍太浪费（一屏 100 行）。
     */
    var memberSet = null;
    function refreshMembers() {
      var set = {};
      try {
        (window.StarLists ? window.StarLists.all() : []).forEach(function (l) {
          Object.keys(l.repos || {}).forEach(function (k) { set[k] = 1; });
        });
      } catch (e) { }
      memberSet = set;
    }
    function inList(name) {
      if (!memberSet) refreshMembers();
      return !!memberSet[name];
    }
    /* 收藏 = 在某个 star 列表里。本地那份 fav_stars 名单已经废弃：
       它和列表是同一件事的两套账，最容易出现「按钮说已收藏、列表里没有」
       或反过来。现在只有一份事实 —— 列表成员。 */
    function isFav(name) { return inList(name); }

    /**
     * 一条 Star 的两个附加件。
     *
     * ⚠️ 为什么不再塞进 repoRow 的 extra：extra 会被放进 row-main 里当**新的一行**
     * （.row-meta 是块级）。收藏按钮走那条路，等于每条下面再挂一行，
     * 整个列表每条都鼓出来一块 —— 就是「收藏单独一行太突兀」。
     *
     * 现在「Star 于 x 天前」并进主 meta 那一行（和语言 / 星数 / 更新时间同排），
     * 收藏按钮去行尾的 .row-side：竖着居中、不占整行，和其他列表长得一致。
     */
    function rowParts(r) {
      var st = relSortTime(r, relTimes);
      var byUpdate = sortKey === 'updated';
      return {
        /* 「最近更新」这一档：卡片上那串时间换成排序真正用的那个（见 relSortTime）。
           不换就会出现「排是按发布/推送时间排的，屏幕上写的是 updated_at，
           两回事」—— 也就是用户看到的「停留几秒后排序错乱」。 */
        time: (byUpdate && st) ? new Date(st).toISOString() : null,
        meta: (r.starred_at
          ? '<span>' + window.icon('star', 12) + window.I18n.t("Star 于 ") + U.timeAgo(r.starred_at) + '</span>'
          : '') + (byUpdate ? relMetaHtml(r, relTimes, st) : ''),
        /* 行尾不再挂「收藏 / 已收藏」：收藏状态就是 star 状态，
           列表里每个仓库本来就都 star 过，再标一遍是废话，
           还和「点一下」的动作混在一起（想取消只能回仓库页）。 */
        side: ''
      };
    }

    /** 长按条目 → 「加入列表」勾选层（官方客户端的同款手势）。
     *  点击仍走 data-go 全局委托打开仓库页，两边不打架；
     *  550ms 比默认的 500ms 稍长一点，快滚列表不容易误弹。
     *  onDone 里重排一次：勾进 / 勾出列表会直接改变「收藏夹」的成员，
     *  列表不刷新就还挂着旧内容。 */
    function bindRowLongPress(list) {
      if (!window.StarLists) return;
      var b = UI.$('#sl', box); if (!b) return;
      UI.$$('.list .list-row', b).forEach(function (el) {
        var full = (el.getAttribute('data-go') || '').replace(/^\//, '');
        var r = null;
        for (var i = 0; i < list.length; i++) if (list[i].full_name === full) { r = list[i]; break; }
        if (r) UI.bindLongPress(el, function () {
          window.StarLists.picker(r, function () { apply(); }, 550);
        });
      });
    }

    function render(list) {
      var b = UI.$('#sl', box); if (!b) return;
      if (!list.length) {
        b.innerHTML = UI.empty('star',
          onlyFav ? window.I18n.t("收藏夹还是空的") : window.I18n.t("没有未分类的仓库"),
          onlyFav ? window.I18n.t("仓库页点 Star 时会自动弹出列表面板；长按条目也能勾进来")
            : window.I18n.t("Star 过的都已收进收藏夹；点亮「全部收藏」可看全部"));
        return;
      }
      b.innerHTML = '<div class="list">' + list.map(function (r) {
        return window.repoRow(r, null, rowParts(r));
      }).join('') + '</div>';
      window.bindRepoCards(b);
      if (window.UI) UI.noticeRefresh(b);
      bindRowLongPress(list);
    }

    /** 选中某个隔层：直接画列表快照 —— 不依赖 starred 分页拉没拉全、
        也不依赖用户有没有取消 star，隔层里的仓库就该一直看得见 */
    function renderListSnap() {
      var b = UI.$('#sl', box); if (!b) return;
      var snaps = window.StarLists ? window.StarLists.reposIn(curList) : [];
      var keyword = kwNow();
      if (keyword) {
        snaps = snaps.filter(function (r) {
          return (r.full_name || '').toLowerCase().indexOf(keyword) >= 0 ||
            (r.description || '').toLowerCase().indexOf(keyword) >= 0;
        });
      }
      if (!snaps.length) {
        b.innerHTML = UI.empty('star', window.I18n.t("这个隔层还是空的"),
          window.I18n.t("再点一下上面高亮的列表名回到全部收藏，长按仓库即可勾进来"));
        return;
      }
      b.innerHTML = '<div class="list">' + snaps.map(function (r) {
        return window.repoRow(r, null, rowParts(r));
      }).join('') + '</div>';
      window.bindRepoCards(b);
      if (window.UI) UI.noticeRefresh(b);
      bindRowLongPress(snaps);
    }

    /** 收藏夹顶部那排分类 chips：全部收藏 / 各列表 / ＋新建。
     *  点击切换隔层；长按列表 chip 重命名 / 删除（删除要二次确认）。 */
    /* 从官网拉一次并刷新。force = 无视节流（切回前台 / 写完用）。
       失败不打断：收藏夹照常能用，只是这一趟没同步上。 */
    function pullFromGitHub(force) {
      if (!window.StarLists || !window.Session || !window.Session.token) return;
      if (!window.GqLists || typeof window.GqLists.syncIfStale !== 'function') return;
      window.GqLists.syncIfStale(!!force).then(function (gls) {
        if (!gls) return;                       // 被节流跳过，不用重绘
        return window.StarLists.syncFromGitHub().then(function () {
          renderChips(); apply();
        });
      }).then(function () {
        /* 双向的另一半：本机攒的老列表搬到官网（只做一次） */
        if (window.StarLists.migrateToGitHub) {
          return window.StarLists.migrateToGitHub().then(function (n) {
            if (n > 0) { renderChips(); apply(); }
          });
        }
      }).catch(function (e) {
        if (e && e.needUserScope) {
          UI.toast(window.I18n.t("令牌缺少 user 权限，列表暂用本机版"));
        }
      });
    }

    /* 从别的 App 切回来时强制同步一次 —— 官网那头多半是在网页上改的，
       不切回来拉一次就永远看不到。只在收藏夹可见时才发请求。 */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (!onlyFav) return;
      pullFromGitHub(true);
    });

    /* 切到收藏夹的那一刻强制拉一次。
       renderChips 里那趟是带节流的（20 秒），刚拉过就会被跳过 ——
       可用户是**刚切进来**，他想看的是此刻官网的样子，不是 20 秒前的。
       切 tab 触发重绘不该狂打请求，所以这一趟只在 onlyFav 从假变真时发。 */
    var wasFav = false;
    function renderChips() {
      var el = UI.$('#fav-chips', box); if (!el) return;
      el.hidden = !onlyFav;
      if (!onlyFav || !window.StarLists) return;
      if (onlyFav && !wasFav) { wasFav = true; pullFromGitHub(true); }
      if (!onlyFav) wasFav = false;
      var lists = window.StarLists.all();
      /* 不再放「全部收藏」这枚 chip：切到「收藏夹」本身就是看全部，
         再挂一个同名按钮，既占位置又和新加的列表名挤在一起。
         要回到全部，点一下当前高亮的那个列表名即可（见下面的 bind）。 */
      var html = lists.map(function (l) {
        var n = l.repos ? Object.keys(l.repos).length : 0;
        return '<button class="chip' + (curList === l.id ? ' active' : '') + '" data-c="' + U.esc(l.id) + '">' +
          U.esc(l.name) + ' ' + n + '</button>';
      }).join('');
      html += '<button class="chip" data-new="1">' + window.icon('plus', 12) + '新建</button>';
      /* 官网同步入口。同步层一直都在（gql-lists.js），但开关默认关着、
         又没有入口能打开 —— 等于功能不存在。这个 chip 就是那个入口。
         开着时打个勾，让人一眼知道列表现在跟账号走。 */
      if (window.GqLists && typeof window.GqLists.settingsSheet === 'function') {
        html += '<button class="chip active" data-cloud="1">' +
          window.icon('sync', 12) + window.I18n.t("已同步</button>");
      }
      el.innerHTML = html;

      /* ═══ 进收藏夹就自动同步 ═══
         先用本机镜像秒开（断网也有东西看），后台补拉官网最新，
         拉到了再重绘。节流 20 秒，切个 tab 不会打一串请求。 */
      pullFromGitHub(false);

      UI.$$('.chip', el).forEach(function (c) {
        if (c.getAttribute('data-cloud')) {
          c.onclick = function () {
            window.GqLists.settingsSheet(function () { renderChips(); apply(); });
          };
          return;
        }
        if (c.getAttribute('data-new')) {
          c.onclick = function () { window.StarLists.editor(null, function () { renderChips(); apply(); }); };
          return;
        }
        var cid = c.getAttribute('data-c') || '';
        c.onclick = function () {
          /* 再点一次已选中的列表 = 回到全部收藏（没有「全部收藏」chip 之后，
           * 这是唯一的回头路，得让它好使） */
          curList = (curList === cid) ? '' : cid;
          renderChips(); apply();
        };
        UI.bindLongPress(c, function () {
          var l = null, all = window.StarLists.all();
          for (var i = 0; i < all.length; i++) if (all[i].id === cid) { l = all[i]; break; }
          if (!l) { curList = ''; renderChips(); apply(); return; }
          UI.menu(l.name, [
            { icon: 'pencil', label: window.I18n.t('重命名'), key: 'rename' },
            { icon: 'trash', label: window.I18n.t('删除列表'), key: 'del' }
          ]).then(function (k) {
            if (!k) return;
            if (k === 'rename') return window.StarLists.editor(l, function () { renderChips(); apply(); });
            /* 删除是危险操作，菜单里再确认一次 —— 长按容易误触 */
            UI.menu(window.I18n.t("删除「") + l.name + '」？', [
              { icon: 'trash', label: window.I18n.t("删除（收藏与仓库本体不受影响）"), key: 'yes' }
            ]).then(function (k2) {
              if (k2 !== 'yes') return;
              window.StarLists.remove(cid);
              if (curList === cid) curList = '';
              UI.toast(window.I18n.t("列表已删除"));
              renderChips();
              apply();
            });
          });
        });
      });
    }

    /** 开关状态只有一个来源：这里改 onlyFav + 按钮点亮态，别处只管调它 */
    function setFav(on) {
      onlyFav = !!on;
      var b = UI.$('#fseg button', box);
      if (b) b.classList.toggle('active', onlyFav);
      /* 每次点亮都从「全部收藏」起步，不停在上次收窄的那个列表 */
      if (onlyFav) curList = '';
    }

    /** 收藏夹 / 隔层 / 关键词筛选，改完重排一次即可，不用再打接口 */
    function apply() {
      refreshMembers();   // 列表成员变了（加入 / 移除 / 官网同步），收藏判定跟着走
      renderChips();   // 每次重排都顺手刷 chips（显隐 / active / 计数最容易过期）
      /* 不点亮时看的是「Star 了但还没归类」的那批。这批为空（全都进过收藏夹了），
         还停在熄灭状态等于给用户看一屏空白 —— 自动点亮一次，直接看全部收藏。
         只自动切一次：用户自己关掉是他的选择，硬掰回去按钮就像失灵。 */
      if (!autoFavDone && !onlyFav && raw.length) {
        autoFavDone = true;
        var loose = false;
        for (var i = 0; i < raw.length; i++) {
          if (!isFav(raw[i].full_name)) { loose = true; break; }
        }
        if (!loose) { setFav(true); renderChips(); }
      }
      if (onlyFav && curList) { renderListSnap(); return; }
      var list = raw.slice().sort(cmp());
      /* 两个范围互补：点亮 = 在任意收藏夹列表里的，熄灭 = 已 Star 但一个列表都没进的 */
      list = list.filter(function (r) {
        var inList = isFav(r.full_name);
        return onlyFav ? inList : !inList;
      });
      var keyword = kwNow();
      if (keyword) {
        list = list.filter(function (r) {
          return (r.full_name || '').toLowerCase().indexOf(keyword) >= 0 ||
            (r.description || '').toLowerCase().indexOf(keyword) >= 0;
        });
      }
      render(list);
    }

    /**
     * 三档排序。
     *
     * ⚠️ 字段的含义容易记反，这里写死：**created 是「这个仓库被 Star 的时间」**，
     * 不是「仓库的创建时间」。
     *
     *  - 最近更新 —— relSortTime 降序：取「最近那一次动静」，
     *    max(最新版本时间, 最近一次推代码)，从新到旧。发完版又补传过安装包的，
     *    版本时间比推代码时间新，就靠这一下把它提到前面
     *  - 最近 Star —— starred_at 降序：刚刚 Star 的排最前
     *  - Star 数   —— 星数降序：星星多的排最前
     *
     * 「最近更新」这一档为什么不用仓库自带的 updated_at：那个字段改一句描述、
     * 被人点个 Star 都会跳，用它排出来的是「谁最近被人动过」，不是「谁发新版了」。
     * 至于为什么是 max 而不是「发过版就用版本时间」：后者会让发过版的整片
     * 沉底、没发过版的整片浮上来，而且跟卡片上显示的时间对不上，
     * 看起来就是排序乱了 —— 详见 relSortTime 上面那段。
     */
    function t(v) { var n = Date.parse(v || ''); return isNaN(n) ? 0 : n; }

    function cmp() {
      if (sortKey === 'count') {
        return function (a, b) { return (b.stargazers_count || 0) - (a.stargazers_count || 0); };
      }
      if (sortKey === 'updated') {
        return function (a, b) { return relSortTime(b, relTimes) - relSortTime(a, relTimes); };
      }
      // 最近 Star：从大到小
      return function (a, b) { return t(b.starred_at) - t(a.starred_at); };
    }

    /**
     * 取数参数：/starred 的 sort / direction 都是**服务端**参数。
     *
     * ⚠️ GitHub 的 /starred **只认 created / updated 两种 sort，没有 pushed**。
     * 早先这里照着 /repos 那套写了 sort=pushed —— 但 /repos 支持 pushed，
     * /starred 不支持，服务端直接当没看见，于是「最近更新」这一档实际拿到的是
     * 默认的 created 顺序，等于一直在「最近 Star 的那批」里排，怎么排都不对。
     * 现在换成有效的 sort=updated。
     *
     *  - 最近更新 → sort=updated&direction=desc：按仓库最近有动静的时间取数。
     *    真正「发没发新版」仍由本地 relSortTime（发布时间 vs pushed_at）决定。
     *  - 最近 Star → sort=created&direction=desc，最近 Star 的排在前面
     *  - Star 数   → 服务端没有按星数排的参数，复用上面那份数据本地排
     *
     * 返回的字符串同时充当 loaded 的标识：切来切去时靠它判断要不要重新拉。
     */
    function loadOrderFor(k) {
      if (k === 'updated') return 'updated:desc';
      return 'created:desc';
    }

    function requestParams(k) {
      var parts = loadOrderFor(k).split(':');
      return { sort: parts[0], direction: parts[1] };
    }

    /* 「加载全部」的翻页上限。一页 100 条，最多 10 页（1000 条）——
       足以覆盖绝大多数账号，又不至于把接口和手机内存拖垮。 */
    var MAX_PAGES = 10;

    /**
     * 把所有 Star 翻页拉回来。
     *
     * 以前只打一次接口（per_page=100、不翻页），Star 超过 100 个就只显示前
     * 100 个 —— 这就是「星标仓库加载不完整」。现在顺着 Link 头里的 next 一页页
     * 往下取，边取边回调，用户不必等全部页回来才看到东西。
     *
     * onProgress(list, done)：list 是「到目前为止累积到的全部条目」，done 表示没有下一页了。
     */
    function fetchAll(params, onProgress) {
      var acc = [];
      function pull(page) {
        return window.API.get('/users/' + login + '/starred',
          Object.assign({ per_page: 100, page: page }, params),
          { accept: 'application/vnd.github.star+json', cache: 60000 }
        ).then(function (r) {
          // 带 star+json 时，每一项被包成 { starred_at, repo } —— 摊平后继续用
          var items = (r.data || []).map(function (x) {
            var repo = (x && x.repo) ? x.repo : x;
            if (x && x.starred_at) repo.starred_at = x.starred_at;
            return repo;
          });
          acc = acc.concat(items);
          var more = !!(r.link && r.link.next) && !!items.length && page < MAX_PAGES;
          if (onProgress) onProgress(acc, !more);
          if (more) return pull(page + 1);
          return acc;
        });
      }
      return pull(1);
    }

    /* 「最近更新」这一档要按发布时间排，得挨个仓库去问。缓存里还新鲜的直接用，
       没问过的并发去问，问完重排一次 —— 别的档位不需要这份数据，也就不必发请求。 */
    function maybeRel() {
      if (sortKey !== 'updated' || !raw.length) return Promise.resolve();
      return fetchReleaseTimes(raw.map(function (r) { return r.full_name; }), function (times) {
        relTimes = times;
        apply();
      });
    }

    function load() {
      var want = loadOrderFor(sortKey);
      // 已经有一份按同样参数取回来的数据就不必再打接口 ——
      // 「Star 时间」和「Star 数」共用一次请求，来回切换都是本地重排，秒切
      if (loaded === want) { apply(); return maybeRel(); }
      var first = !raw.length;
      var b = UI.$('#sl', box); if (b && first) b.innerHTML = UI.skeleton(4);
      // 换取数键要重新拉：先给个转圈，列表原地不动 ——
      // 否则点下去一秒钟没动静，又变成「看着像没反应」
      if (!first) UI.loading(true);
      loaded = want;
      /* 翻页过程中每拿到一页就先画一遍，别让人盯着一片空白等全部页回来。 */
      return fetchAll(requestParams(sortKey), function (list, done) {
        raw = list;
        apply();
        if (done) maybeRel();
      }).catch(function (e) {
        loaded = null;   // 失败了不算「已加载」，下次进来重新拉
        var b2 = UI.$('#sl', box); if (b2) b2.innerHTML = UI.errorBox(e);
      }).then(function () { if (!first) UI.loading(false); });
    }

    UI.$$('#sseg button', box).forEach(function (btn) {
      btn.onclick = function () {
        UI.$$('#sseg button', box).forEach(function (x) { x.classList.remove('active'); });
        btn.classList.add('active');
        sortKey = btn.getAttribute('data-v') || 'updated';
        load();
      };
    });

    UI.$$('#fseg button', box).forEach(function (btn) {
      btn.onclick = function () {
        /* 单按钮开关：亮着 = 只看收藏夹里的（默认全部收藏，点某个列表名可收窄），
           灭掉 = 只看还没归类的。不再有「全部」那个按钮。 */
        setFav(!onlyFav);
        if (raw.length) apply(); else load();
      };
    });

    if (opts.kw) {
      /* 共用搜索框：把「按最新关键词重筛」交给外层，它输入时两边一起刷新 */
      if (opts.bind) opts.bind(apply);
    } else {
      /* 自己的搜索框：输入节流后重画，点清除立刻按空词重画 */
      var sfilter = U.debounce(function () {
        var e = UI.$('#sf', box);
        ownKw = e ? e.value.trim().toLowerCase() : '';
        apply();
      }, 300);
      UI.onSearch(box, 'sf', {
        input: function () { sfilter(); },
        clear: function () { ownKw = ''; apply(); }
      });
    }

    return load();
  }

  /** 绑定「新建仓库」按钮（列表顶部 + 空态各一个） */
  function bindNewRepo(box) {
    ['#newrepo', '#newrepo2'].forEach(function (sel) {
      var b = UI.$(sel, box);
      if (b) b.onclick = function () { window.newRepo(); };
    });
  }

  function peopleList(ep, box, panel) {
    var st = UI.listState(box);
    st.loading(4);
    return window.API.get(ep, { per_page: 100 }, { cache: 60000 }).then(function (r) {
      if (!document.body.contains(box)) return;
      var ok = st.list((r.data || []).map(function (u) {
        return '<button class="list-row" data-go="/' + U.esc(u.login) + '">' + UI.avatar(u.login, u.avatar_url, 40) +
          '<span class="row-main"><span class="row-title">' + U.esc(u.login) + '</span>' +
          (u.name ? '<span class="row-desc">' + U.esc(u.name) + '</span>' : '') + '</span></button>';
      }));
      if (!ok) st.empty('people', window.I18n.t("暂无用户"));
      if (panel) panel.filter();
    }).catch(function (e) { st.error(e); });
  }

  function orgList(login, box, panel) {
    var st = UI.listState(box);
    st.loading(3);
    return window.API.get('/users/' + login + '/orgs', { per_page: 100 }, { cache: 60000 }).then(function (r) {
      if (!document.body.contains(box)) return;
      var ok = st.list((r.data || []).map(function (o) {
        return '<button class="list-row" data-go="/' + U.esc(o.login) + '">' + UI.avatar(o.login, o.avatar_url, 40, true) +
          '<span class="row-main"><span class="row-title">' + U.esc(o.login) + '</span>' +
          (o.description ? '<span class="row-desc">' + U.esc(o.description) + '</span>' : '') + '</span></button>';
      }));
      if (!ok) st.empty('organization', window.I18n.t("没有加入的组织"));
      if (panel) panel.filter();
    }).catch(function (e) { st.error(e); });
  }

  function memberList(org, box, panel) {
    var st = UI.listState(box);
    st.loading(3);
    return window.API.get('/orgs/' + org + '/members', { per_page: 100 }, { cache: 60000 }).then(function (r) {
      if (!document.body.contains(box)) return;
      var ok = st.list((r.data || []).map(function (u) {
        return '<button class="list-row" data-go="/' + U.esc(u.login) + '">' + UI.avatar(u.login, u.avatar_url, 40) +
          '<span class="row-main"><span class="row-title">' + U.esc(u.login) + '</span>' +
          '<span class="row-desc">' + (u.type === 'User' ? window.I18n.t('成员') : '机器人') + '</span></span></button>';
      }));
      if (!ok) st.empty('people', window.I18n.t("没有公开成员"));
      if (panel) panel.filter();
    }).catch(function (e) { st.error(e); });
  }

  function activity(login, box, panel) {
    var st = UI.listState(box);
    st.loading(4);
    return window.API.get('/users/' + login + '/events/public', { per_page: 50 }, { cache: 30000 }).then(function (r) {
      if (!document.body.contains(box)) return;
      var ok = st.list((r.data || []).map(window.renderEvent));
      if (!ok) st.empty('rss', '暂无公开动态');
      window.bindHashLinks(box);
      if (panel) panel.filter();
    }).catch(function (e) { st.error(e); });
  }

  /* ============ Gist ============ */
  P.gists = {
    title: window.I18n.t('我的 Gist'),
    render: function (ctx, host) {
      if (!window.Session.isLogin) return window.needLogin(host);
      var type = ctx.query.type === 'starred' ? 'starred' : 'mine';
      /* 与「我的议题」同一副骨架：分段 + 搜索 + 列表，全交给 UI.listPanel。
         以前这里的筛行、清除按钮、零命中提示都是手写的另一份，跟议题页两套。 */
      var p = UI.listPanel(host, {
        id: 'gi',
        seg: {
          items: [{ key: 'mine', label: window.I18n.t('我的') }, { key: 'starred', label: window.I18n.t('已 Star') }],
          value: type
        },
        search: window.I18n.t('按描述或文件名筛选'),
        tip: window.I18n.t('没有匹配的 Gist'),
        skeleton: 4
      });
      /* 我的 / 已 Star 是同一页的两档：replace，别每切一次压一条历史 */
      p.onSeg = function (v) { window.Router.replace('/gists?type=' + v); };

      /* 切走 / 切回来都要先把 Fab 收起来：路由只在进页面那一刻清一次，
         从带 Fab 的页面切到「已 Star」列表时没人管它，会残留成可点的新建按钮 */
      document.getElementById('fab').hidden = true;
      var pending = gistList(type === 'starred' ? '/gists/starred' : '/gists', p.body, p);
      /* 列表是异步画的：画完把当前关键词再筛一遍，免得切档/重载后筛选「自动失效」 */
      if (pending && pending.then) pending.then(function () { p.filter(); }, function () { });

      // 新建按钮只长在「我的」列表上；收藏列表里放它是给别人新建
      if (type === 'mine') {
        var fab = document.getElementById('fab');
        fab.hidden = false;
        fab.innerHTML = window.icon('plus', 24);
        fab.onclick = function () { newGist(); };
      }
    }
  };

  /* ------------------------------------------------------------------
   * 大文件补齐：单个文件超过 1MB 时，REST 不返回正文
   *
   * 那种文件回来长这样：{ content: "", truncated: true, raw_url: "https://…" }。
   * 详情页与编辑器以前直接读 content，于是大文件永远是一块空白；
   * 更糟的是在编辑器里改一下保存，会把服务端原有的内容覆盖成空。
   * raw_url 是绝对地址（gist.githubusercontent.com），buildUrl 对 ^https?: 原样放行，
   * 所以直接用现成的 API.text 取纯文本，不必另开一条传输通道。
   * 只补被截断的那几个：其余文件本来就有正文，不重复请求。
   * ------------------------------------------------------------------ */
  function fillGistFiles(g) {
    var files = (g && g.files) || {};
    var need = Object.keys(files).filter(function (n) { return files[n] && files[n].truncated; });
    if (!need.length) return Promise.resolve(g);
    return Promise.all(need.map(function (n) {
      var f = files[n];
      if (!f.raw_url) return null;
      return window.API.text(f.raw_url, 'text/plain').then(function (txt) {
        if (typeof txt !== 'string') return;
        f.content = txt;
        f.truncated = false;
      }).catch(function () { /* 单个文件取不到，不该拖垮整页 */ });
    })).then(function () { return g; });
  }

  /* ------------------------------------------------------------------
   * Gist 编辑器（新建 / 编辑共用，支持多文件）
   *
   * PATCH /gists/:id 的 files 语义与网页端一致：
   *   新增文件   { "a.py": { content } }
   *   改内容     { "a.py": { content } }                   同名覆盖
   *   改名       { "b.py": { filename: "a.py", content } }  新键里指回旧名
   *   删除文件   { "a.py": null }                           必须置 null；
   *              写成空串是「清空内容」，文件本身还在
   *   没动过的文件整段省略，服务端保留原样。
   * 老版本只有「一个文件名 + 一个内容框」：多文件 Gist 只改得动第一个，
   * 删除文件这条路根本没有，改名还得靠「新建一个 + 指回旧名」。
   * ------------------------------------------------------------------ */
  function gistEditor(opt) {
    opt = opt || {};
    var isNew = !opt.id;
    var root = document.getElementById('sheet-root');
    /* rows 是编辑中的每一行。orig = 它在服务端的原名（新建时为 null），
       origContent 用来判断内容到底改没改 —— 没改的文件不往 PATCH 里塞。 */
    var rows = [];
    var seed = (opt.files && opt.files.length) ? opt.files : [{ name: '', content: '' }];
    seed.forEach(function (f) {
      rows.push({
        orig: isNew ? null : (f.name || ''),
        name: f.name || '',
        content: f.content || '',
        origContent: f.content || '',
        broken: !!f.truncated
      });
    });
    var del = [];

    function fileBlock(r, i) {
      return '<div class="gfile" data-r="' + i + '">' +
        '<div class="section-title" style="padding-top:12px">' + window.icon('file-code', 14) + ' ' +
        window.tf('文件 {n}', { n: i + 1 }) +
        (rows.length > 1 ? '<button class="btn danger sm" style="margin-left:auto" data-rm="' + i + '">' + window.I18n.t('删除') + '</button>' : '') +
        '</div>' +
        '<div class="field"><label>' + window.I18n.t('文件名') + '</label>' +
        UI.input({ id: 'gfn' + i, mono: 1, value: r.name, placeholder: 'main.py', attrs: 'spellcheck="false"' }) +
        (r.broken
          ? '<div class="hint" style="color:var(--danger)">' + window.I18n.t('这个文件超过 1MB，内容没能取到；不动它就会原样保留在服务端。') + '</div>'
          : '<div class="hint">' + window.I18n.t('带扩展名才能让 GitHub 认出语言、给出高亮，例如 main.py、app.js。') + '</div>') +
        '</div>' +
        '<div class="field"><label>' + window.I18n.t('内容') + '</label>' +
        '<textarea class="textarea" style="min-height:220px" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" placeholder="' +
        window.I18n.t('把代码贴在这里') + '">' + U.esc(r.content) + '</textarea></div></div>';
    }

    var body =
      '<div class="field"><label>' + window.I18n.t('描述') + '</label>' +
      UI.input({ id: 'gd', value: opt.description || '', placeholder: window.I18n.t('一句话说明这段代码是干什么的') }) + '</div>' +
      '<div class="field"><label>' + window.I18n.t('可见性') + '</label>' +
      (isNew
        ? UI.seg('gpseg', [{ key: '0', label: window.I18n.t('私密') }, { key: '1', label: window.I18n.t('公开') }], opt.public === false ? '0' : '1') +
          '<div class="hint">' + window.I18n.t('私密 Gist 不会出现在搜索里，但拿到链接的人依然能打开 —— 它不等于安全。') + '</div>'
        : '<div class="rowflex" style="gap:8px"><span class="chip">' + (opt.public === false ? window.I18n.t('私密') : window.I18n.t('公开')) + '</span>' +
          '<span class="muted" style="font-size:12px">' + window.I18n.t('创建后不能改（GitHub 不支持，网页端也一样）') + '</span></div>') +
      '</div>' +
      '<div id="gfiles"></div>' +
      '<button class="btn block" id="gadd" style="margin-top:10px">' + window.icon('plus', 14) + ' ' + window.I18n.t('添加文件') + '</button>';

    UI.sheet({
      title: isNew ? window.I18n.t('新建 Gist') : window.I18n.t('编辑 Gist'), full: true, body: body,
      foot: UI.sheetFoot({
        extra: isNew ? '' : '<button class="btn danger" data-del>' + window.I18n.t('删除') + '</button>',
        ok: isNew ? window.I18n.t('创建') : window.I18n.t('保存')
      }),
      onMount: function () {
        var box = root.querySelector('#gfiles');
        var pub = opt.public !== false;
        var segs = UI.$$('#gpseg button', root);
        segs.forEach(function (b) {
          b.onclick = function () {
            pub = b.getAttribute('data-v') === '1';
            segs.forEach(function (x) { x.classList.remove('active'); });
            b.classList.add('active');
          };
        });

        /* DOM 是真源：每次增删文件前先把输入框里的字收回 rows，
           否则重画一遍文件列表就把用户刚敲的内容丢了。 */
        function collect() {
          UI.$$('.gfile', box).forEach(function (el, i) {
            var r = rows[i];
            if (!r) return;
            var inp = el.querySelector('input');
            var ta = el.querySelector('textarea');
            if (inp) r.name = inp.value;
            if (ta) r.content = ta.value;
          });
        }

        function paint() {
          box.innerHTML = rows.map(fileBlock).join('');
          UI.$$('[data-rm]', box).forEach(function (b) {
            b.onclick = function () {
              collect();
              var i = Number(b.getAttribute('data-rm'));
              var r = rows[i];
              if (!r || rows.length <= 1) return;
              if (!r.orig) { rows.splice(i, 1); paint(); return; }
              UI.confirm(window.I18n.t('删除文件'),
                window.tf('保存后 {name} 会从这个 Gist 里删掉。', { name: r.orig }),
                window.I18n.t('删除'), true).then(function (ok) {
                if (!ok) return;
                del.push(r.orig);
                rows.splice(i, 1);
                paint();
              });
            };
          });
        }
        paint();

        /*
          添加一个空文件。**不要**在这里 focus 新出来的正文框 ——
          点「添加文件」的人下一步往往先填文件名，自动聚焦正文会把软键盘
          顶起来，挡住刚加的那一行、也挡住下面的「创建」按钮。
          以前末尾有 `tas[tas.length-1].focus()`，就是它唤起键盘的。
        */
        root.querySelector('#gadd').onclick = function () {
          collect();
          rows.push({ orig: null, name: '', content: '', origContent: '', broken: false });
          paint();
        };

        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        var db = root.querySelector('[data-del]');
        if (db) db.onclick = function () { UI.closeSheet(); deleteGist(opt.id); };

        root.querySelector('[data-yes]').onclick = function () {
          collect();
          var desc = root.querySelector('#gd').value.trim();
          var files = {}, seen = {}, kept = 0;
          for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            var name = String(r.name || '').trim().replace(/^\/+/, '');
            if (!name) return UI.toast(window.I18n.t('请填文件名'));
            if (seen[name]) return UI.toast(window.tf('文件名重复：{name}', { name: name }));
            seen[name] = 1;
            var renamed = !!(r.orig && name !== r.orig);
            var touched = r.content !== r.origContent || renamed;
            /* 正文没取到的文件又没动过：不发空串，否则等于把服务端内容清空 */
            if (r.broken && !touched) { kept++; continue; }
            if (isNew || !r.orig) { files[name] = { content: r.content }; continue; }
            if (!renamed) {
              if (r.content !== r.origContent) files[r.orig] = { content: r.content };
            } else {
              files[name] = { filename: r.orig, content: r.content };
            }
          }
          del.forEach(function (n) { files[n] = null; });
          var fileChanged = Object.keys(files).length > 0;
          if (!isNew && !fileChanged && desc === String(opt.description || '').trim()) {
            return UI.toast(kept ? window.I18n.t('没有可保存的改动') : window.I18n.t('没有任何改动'));
          }
          var payload = { description: desc };
          if (fileChanged) payload.files = files;
          /* public 只在新建时有效：PATCH 不接受这个字段，可见性创建后不能改 */
          if (isNew) payload['public'] = pub;

          UI.loading(true);
          var call = isNew
            ? window.API.post('/gists', payload)
            : window.API.patch('/gists/' + opt.id, payload);
          call.then(function (res) {
            UI.loading(false);
            UI.closeSheet();
            UI.toast(isNew ? window.I18n.t('Gist 已创建') : window.I18n.t('已保存'));
            /* 列表与详情都有 30 秒缓存，刚改完必须作废，否则点回去还是旧的 */
            try { window.API.clearCache('/gists'); } catch (e) { }
            if (isNew) {
              var g = res && res.data;
              if (g && g.id) window.Router.go('/gist/' + g.id);
              else window.Router.reload();
            } else {
              window.Router.reload();
            }
          }).catch(function (e) {
            UI.loading(false);
            UI.toast((isNew ? window.I18n.t('创建失败：') : window.I18n.t('保存失败：')) +
              (e.status === 422 ? window.I18n.t('内容不合法，请检查文件名') : e.message));
          });
        };
      }
    });
  }

  function newGist() {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    gistEditor({});
  }

  /** 从详情 / 菜单进入编辑：所有文件一起进编辑器，多文件不再砍成一个 */
  function editGist(g) {
    var files = g.files || {};
    var names = Object.keys(files);
    if (!names.length) return UI.toast(window.I18n.t('这个 Gist 没有文件'));
    gistEditor({
      id: g.id,
      description: g.description,
      public: g.public,
      files: names.map(function (n) {
        return { name: n, content: files[n].content || '', truncated: !!files[n].truncated };
      })
    });
  }

  function deleteGist(id) {
    UI.confirm(window.I18n.t("删除 Gist？"), window.I18n.t("连同其中的所有文件和 Fork 关系一起删掉，无法恢复。"), window.I18n.t('删除'), true)
      .then(function (ok) {
        if (!ok) return;
        UI.loading(true);
        window.API.del('/gists/' + id).then(function () {
          UI.loading(false); UI.toast(window.I18n.t('已删除'));
          window.Router.go('/gists');
          window.Router.reload();
        }).catch(function (e) {
          UI.loading(false);
          UI.toast(window.I18n.t('删除失败：') + (e.status === 403 ? window.I18n.t("这个 Gist 不属于你") : e.message));
        });
      });
  }

  window.newGist = newGist;

  /* ------------------------------------------------------------------
   * Gist 的操作菜单（详情页右上角、我的 Gist 列表长按，共用这一份）
   *
   * Star 的状态只能查出来：REST 没有「单个 gist 是否已 star」的字段，
   * 只有 /gists/starred 这个列表。所以菜单是**先查再弹**，
   * 查到之前不显示菜单 —— 总比先摆一个「Star」再悄悄变成「取消 Star」好。
   * 结果走 60 秒缓存，来回点开不会每次都发请求。
   * ------------------------------------------------------------------ */
  function gistStarred(id) {
    return window.API.get('/gists/starred', { per_page: 100 }, { cache: 60000 })
      .then(function (r) {
        var list = r.data || [];
        for (var i = 0; i < list.length; i++) {
          if (String(list[i] && list[i].id) === String(id)) return true;
        }
        return false;
      })
      .catch(function () { return false; });
  }

  /** Star / 取消 Star：PUT 加、DELETE 去，两种都回 204，只看有没有抛错 */
  function toggleGistStar(id, starred) {
    var done = starred ? window.API.del('/gists/' + id + '/star') : window.API.put('/gists/' + id + '/star', {});
    return done.then(function () {
      /* 星标列表变了，缓存得作废，否则再点开菜单还是旧状态 */
      try { window.API.clearCache('/gists/starred'); } catch (e) {
     }
      UI.toast(starred ? window.I18n.t('已取消 Star') : window.I18n.t('已 Star'));
    }).catch(function (e) {
      UI.toast((starred ? window.I18n.t('取消 Star 失败：') : window.I18n.t('Star 失败：')) + e.message);
    });
  }

  /** 编辑某个 Gist：列表项里没有文件正文，先拉一份完整的再进编辑器 */
  function editGistById(id, hint) {
    /* 详情页手上已经有完整内容就直接用；但大文件可能是 truncated 的，
       那必须在打开编辑器之前补齐 —— 否则编辑框里是空的，一保存就把服务端内容抹掉。 */
    if (hint && hint.files) {
      var hs = Object.keys(hint.files);
      if (hs.length && hs.every(function (n) {
        var f = hint.files[n];
        return f && f.content != null && !f.truncated;
      })) {
        return editGist(hint);
      }
    }
    window.API.get('/gists/' + id, null, { cache: 0 }).then(function (r) {
      /* API.get 回的是 { data, status, headers } 这层信封，不是 Gist 本身 */
      var g = r && r.data;
      if (!g || !g.id) throw new Error(window.I18n.t('返回内容为空'));
      return fillGistFiles(g);
    }).then(function (g) {
      if (g) editGist(g);
    }).catch(function (e) { UI.toast(window.I18n.t('读取 Gist 失败：') + e.message); });
  }

  /**
   * 复制 Gist 文件的**直链**（raw 地址，点开就是纯文本）：
   *   单文件 → 直接复制
   *   多文件 → 先选是哪个文件（不然「复制单文件直链」复的是哪一个都说不清）
   * raw_url 列表接口就带着，没有时按 GitHub 的固定格式拼一个。
   */
  function gistRawUrl(g, name) {
    var f = g.files && g.files[name];
    if (f && f.raw_url) return f.raw_url;
    var owner = (g.owner && g.owner.login) || '';
    return 'https://gist.githubusercontent.com/' + owner + '/' + g.id + '/raw/' + encodeURIComponent(name);
  }

  function copyGistRaw(g) {
    var names = Object.keys(g.files || {});
    if (!names.length) return UI.toast(window.I18n.t('这个 Gist 没有文件'));
    if (names.length === 1) return UI.copy(gistRawUrl(g, names[0]), window.I18n.t('已复制单文件直链'));
    UI.menu(window.I18n.t('选一个文件'), names.map(function (n) {
      return { icon: 'file', label: n, key: n };
    })).then(function (n) {
      if (n) UI.copy(gistRawUrl(g, n), window.I18n.t('已复制单文件直链'));
    });
  }

  function gistMenu(g, opt) {
    var mine = !!(window.Session.user && g.owner && g.owner.login === window.Session.user.login);
    gistStarred(g.id).then(function (starred) {
      var items = [];
      if (mine) {
        items.push({ icon: 'pencil', label: window.I18n.t('编辑'), key: 'edit' });
        items.push({ icon: 'trash', label: window.I18n.t('删除'), key: 'del' });
      } else {
        items.push({ icon: 'repo-forked', label: window.I18n.t('Fork 到我的 Gist'), key: 'fork' });
      }
      items.push('-');
      items = items.concat([
        {
          icon: starred ? 'star-fill' : 'star',
          label: starred ? window.I18n.t('取消 Star') : window.I18n.t('Star'),
          key: 'star'
        },
        { icon: 'download', label: window.I18n.t('下载 ZIP'), key: 'zip' },
        { icon: 'code', label: window.I18n.t('复制嵌入代码'), key: 'embed' },
        { icon: 'copy', label: window.I18n.t('复制克隆地址'), key: 'clone' },
        { icon: 'file-code', label: window.I18n.t('复制单文件直链'), key: 'raw' },
        { icon: 'history', label: window.I18n.t('修订历史'), key: 'rev' },
        { icon: 'link-external', label: window.I18n.t('在浏览器打开'), key: 'web' },
        { icon: 'share-android', label: window.I18n.t('分享'), key: 'share' }
      ]);
      UI.menu(window.I18n.t('操作'), items).then(function (k) {
        if (!k) return;
        if (k === 'edit') return editGistById(g.id, g);
        if (k === 'del') return deleteGist(g.id);
        if (k === 'fork') return gistFork(g);
        if (k === 'rev') return gistRevisions(g);
        if (k === 'star') return toggleGistStar(g.id, starred);
        if (k === 'zip') return gistZip(g);
        if (k === 'embed') return gistEmbed(g);
        if (k === 'clone') return UI.copy(g.git_pull_url || ('https://gist.github.com/' + g.id), window.I18n.t('已复制'));
        if (k === 'raw') return copyGistRaw(g);
        if (k === 'web') return window.openWeb(g.html_url || ('https://gist.github.com/' + g.id));
        if (k === 'share') {
          var url = g.html_url || ('https://gist.github.com/' + g.id);
          return NativeBridge.share ? NativeBridge.share(url, g.description || 'Gist') : UI.copy(url);
        }
      });
    });
  }

  /* ------------------------------------------------------------------
   * Fork / 下载 ZIP / 嵌入代码
   *
   * 三件事网页端都有，App 里以前一件都没有，只能「在浏览器打开」绕过去。
   * 三者都没有现成的好接口：
   *   Fork     → POST /gists/:id/forks（201，返回的是新那份 Gist 自身）
   *   ZIP      → 没有 REST，只有 gist.github.com/:id/download 这个直链
   *   嵌入代码 → 固定格式的 <script src="…/:user/:id.js">，自己拼
   * ------------------------------------------------------------------ */
  function gistFork(g) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    UI.loading(true);
    window.API.post('/gists/' + g.id + '/forks', {}).then(function (r) {
      UI.loading(false);
      try { window.API.clearCache('/gists'); } catch (e) { }
      var n = r && r.data;
      UI.toast(window.I18n.t('已 Fork 到你的 Gist'));
      if (n && n.id) window.Router.go('/gist/' + n.id);
    }).catch(function (e) {
      UI.loading(false);
      UI.toast(window.I18n.t('Fork 失败：') + e.message);
    });
  }

  function gistZip(g) {
    var owner = (g.owner && g.owner.login) || 'gist';
    var name = (owner + '-' + String(g.id).substring(0, 8) + '.zip').replace(/[^\w.-]/g, '_');
    var hdrs = {};
    if (window.Session.token) hdrs['Authorization'] = 'Bearer ' + window.Session.token;
    window.API.downloadFile('https://gist.github.com/' + g.id + '/download', name,
      { headers: hdrs, category: 'gist' });
  }

  function gistEmbed(g) {
    var owner = (g.owner && g.owner.login) || '';
    var src = 'https://gist.github.com/' + (owner ? owner + '/' : '') + g.id + '.js';
    UI.copy('<script src="' + src + '"></' + 'script>', window.I18n.t('已复制嵌入代码'));
  }

  /* ------------------------------------------------------------------
   * 修订历史：只列版本 + 看某一版的全文（不做逐行对比）
   *
   * GitHub 没有 gist 的 diff 接口：/gists/:id/commits 给的是版本列表
   * （version、committed_at、change_status 的增删行数），单版正文要从
   * /gists/:id/:sha 再取一次。所以这里就是「列表 → 某一版全文」两级。
   * ------------------------------------------------------------------ */
  function gistRevisions(g) {
    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: window.I18n.t('修订历史'),
      body: '<div id="rv"><div class="spinner"></div></div>',
      onMount: function () {
        window.API.get('/gists/' + g.id + '/commits', { per_page: 30 }).then(function (r) {
          var box = root.querySelector('#rv');
          if (!box) return;
          var list = r.data || [];
          if (!list.length) {
            box.innerHTML = UI.empty('history', window.I18n.t('暂无修订记录'), '');
            return;
          }
          box.innerHTML = '<div class="list">' + list.map(function (c) {
            var cs = c.change_status || {};
            var meta = (c.committed_at ? U.timeAgo(c.committed_at) : '');
            if (cs.total) meta += ' · +' + (cs.additions || 0) + ' −' + (cs.deletions || 0);
            return '<button class="list-row" data-sha="' + U.esc(c.version || '') + '">' +
              window.icon('history', 16) +
              '<span class="row-main"><span class="row-title mono">' + U.esc(String(c.version || '').substring(0, 7)) + '</span>' +
              '<span class="row-desc">' + U.esc(meta) + '</span></span>' +
              window.icon('chevron-right', 16) + '</button>';
          }).join('') + '</div>';
          UI.$$('[data-sha]', box).forEach(function (b) {
            b.onclick = function () { gistRevisionView(g, b.getAttribute('data-sha')); };
          });
        }).catch(function (e) {
          var box = root.querySelector('#rv');
          if (box) box.innerHTML = UI.errorBox(e);
        });
      }
    });
  }

  /** 看某一版：/gists/:id/:sha 返回那一刻的完整 Gist（含每个文件正文） */
  function gistRevisionView(g, sha) {
    if (!sha) return;
    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: window.tf('版本 {sha}', { sha: String(sha).substring(0, 7) }),
      full: true,
      body: '<div id="rvb"><div class="spinner"></div></div>',
      onMount: function () {
        window.API.get('/gists/' + g.id + '/' + sha).then(function (r) {
          var v = r && r.data;
          if (!v || !v.files) throw new Error(window.I18n.t('这一版没有内容'));
          return fillGistFiles(v).then(function () {
            var box = root.querySelector('#rvb');
            if (!box) return;
            var files = v.files, names = Object.keys(files);
            box.innerHTML =
              (v.description ? '<div class="muted" style="margin-bottom:8px">' + U.esc(v.description) + '</div>' : '') +
              names.map(function (n) {
                return '<div class="section-title" style="padding-top:12px">' + window.icon('file-code', 14) + ' ' + U.esc(n) +
                  '<button class="btn sm" style="margin-left:auto" data-cp="' + U.esc(n) + '">' + window.I18n.t('复制') + '</button></div>' +
                  '<div class="code-wrap"><pre style="font-size:var(--code-font, 13px)"></pre></div>';
              }).join('');
            var pres = UI.$$('pre', box);
            names.forEach(function (n, i) {
              var f = files[n] || {};
              var pre = pres[i];
              if (!pre) return;
              try {
                pre.innerHTML = window.hljs
                  ? hljs.highlightAuto(f.content || '', [f.language ? f.language.toLowerCase() : '']).value
                  : U.esc(f.content || '');
              } catch (e) { pre.textContent = f.content || ''; }
            });
            UI.$$('[data-cp]', box).forEach(function (b) {
              b.onclick = function () {
                var f = files[b.getAttribute('data-cp')] || {};
                UI.copy(f.content || '', window.I18n.t('已复制'));
              };
            });
          });
        }).catch(function (e) {
          var box = root.querySelector('#rvb');
          if (box) box.innerHTML = UI.errorBox(e);
        });
      }
    });
  }

  /** 给 Gist 写评论：POST /gists/:id/comments（以前详情页只读，写不了） */
  function gistComment(id) {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    var root = document.getElementById('sheet-root');
    UI.sheet({
      title: window.I18n.t('发表评论'),
      body: '<textarea class="textarea" id="gcm" style="min-height:160px" placeholder="' +
        window.I18n.t('支持 Markdown') + '"></textarea>',
      foot: UI.sheetFoot({ ok: window.I18n.t('提交评论') }),
      onMount: function () {
        var ta = root.querySelector('#gcm');
        setTimeout(function () { try { ta.focus(); } catch (e) { } }, 150);
        root.querySelector('[data-no]').onclick = function () { UI.closeSheet(); };
        root.querySelector('[data-yes]').onclick = function () {
          var v = ta.value.trim();
          if (!v) return UI.toast(window.I18n.t('请输入内容'));
          UI.loading(true);
          window.API.post('/gists/' + id + '/comments', { body: v }).then(function () {
            UI.loading(false);
            UI.closeSheet();
            UI.toast(window.I18n.t('评论已发布'));
            /* 详情与评论列表都有缓存，评论数变了要一起作废 */
            try { window.API.clearCache('/gists/' + id); } catch (e) { }
            window.Router.reload();
          }).catch(function (e) {
            UI.loading(false);
            UI.toast(window.I18n.t('发布失败：') + e.message);
          });
        };
      }
    });
  }

  /**
   * 一个 Gist 一行。**全 App 只有这一份** —— 我的 Gist / 我 Star 的 Gist /
   * 首页快捷列表里的 Gist 都调它，三处长得一样、改一处三处一起变。
   *
   * opt.gi：行在源数组里的下标，只给「长按出 gistMenu」那条路用（回调要拿回对象）。
   * 首页快照里没有 owner.avatar_url 也能画（avatar 自己会兜底）。
   */
  function gistRow(g, opt) {
    opt = opt || {};
    var files = Object.keys(g.files || {});
    /* data-q：这一行能被搜到的全部文字（描述 + 每个文件名），筛选时只比对它 */
    var hay = ((g.description || '') + ' ' + files.join(' ')).toLowerCase();
    return '<button class="list-row" data-go="/gist/' + U.esc(g.id) + '"' +
      (typeof opt.gi === 'number' ? ' data-gi="' + opt.gi + '"' : '') +
      ' data-q="' + U.esc(hay) + '">' +
      UI.avatar(g.owner ? g.owner.login : 'ghost', g.owner ? g.owner.avatar_url : '', 32) +
      '<span class="row-main"><span class="row-title mono tiny">' + U.esc(files[0] || '(空)') + '</span>' +
      '<span class="row-desc">' + U.esc(g.description || (files.length > 1 ? files.length + window.I18n.t(' 个文件') : window.I18n.t('无描述'))) + '</span>' +
      '<span class="row-meta"><span>' + window.icon('comment', 12) + (g.comments || 0) + '</span>' +
      (g.public ? '<span class="chip">' + window.I18n.t('公开') + '</span>' : '<span class="chip">' + window.I18n.t('私密') + '</span>') +
      '<span>' + U.timeAgo(g.updated_at) + '</span></span></span></button>';
  }
  window.gistRow = gistRow;

  function gistList(ep, box, panel) {
    UI.listState(box).loading(4);
    var cached = [];
    function paint() {
      box.innerHTML = cached.length ? '<div class="list">' + cached.map(function (g, gi) {
        return gistRow(g, { gi: gi });
      }).join('') + '</div>' : UI.empty('code-square', window.I18n.t("暂无 Gist"), '');
      window.bindRepoCards(box);
      /* 长按出操作菜单：与详情页右上角同一个 gistMenu。
         松手带出的合成 click 要吞掉，否则 data-go 委托会把页面跳走。 */
      if (window.UI && UI.bindLongPress) {
        UI.$$('.list .list-row', box).forEach(function (el) {
          var g = cached[Number(el.getAttribute('data-gi'))];
          if (!g) return;
          var wasLong = UI.bindLongPress(el, function () { gistMenu(g); }, 550);
          el.addEventListener('click', function (ev) {
            if (wasLong()) { ev.stopPropagation(); ev.preventDefault(); }
          });
        });
      }
      if (panel) panel.filter();
    }
    /* 以前是 per_page:100 一把抓完：第 101 个 Gist 之后就永远不出现了。
       现在按 100 一页翻（最多 5 页 = 500 个），每翻到一页先把已到手的那批画出来，
       弱网下不必等所有页回来才看见内容。 */
    return window.API.paged(ep, { per_page: 100 }, 5, { cache: 30000 }, function (all) {
      cached = all;
      if (document.body.contains(box)) paint();
    }).then(function (r) {
      cached = r.data || [];
      if (document.body.contains(box)) paint();
    }).catch(function (e) { if (document.body.contains(box)) UI.listState(box).error(e); });
  }

  P.gist = {
    title: 'Gist',
    render: function (ctx, host) {
      host.innerHTML = '<div class="card flat" style="border:0">' + UI.skeleton(4) + '</div>';
      // 渲染纪元：响应比返回键慢时页面已换人，整份丢弃（见 Router.render 注释）
      var epoch = window.Router.viewEpoch;
      return window.API.get('/gists/' + ctx.id, null, { cache: 30000 }).then(function (r) {
        if (epoch !== window.Router.viewEpoch) return;
        var g = r.data;
        /* 必须带 id：`typeof [] === 'object'` 会把空数组放过去，后面所有字段都是 undefined */
        if (!g || typeof g !== 'object' || !g.id) {
          host.innerHTML = UI.errorBox(new Error(window.I18n.t("Gist 内容读取失败")));
          return;
        }
        /* 超过 1MB 的文件正文要另取：补齐之后再画，否则那一块永远是空白 */
        return fillGistFiles(g).then(function () {
          if (epoch !== window.Router.viewEpoch) return;
          var files = g.files || {};
          var names = Object.keys(files);
          host.innerHTML =
            '<div class="detail-head">' +
            '<div class="detail-title" style="font-size:17px">' + U.esc(g.description || names[0] || 'Gist') + '</div>' +
            '<div class="detail-sub">' + (g.owner ? UI.avatar(g.owner.login, g.owner.avatar_url, 20) + '<a href="#/' + U.esc(g.owner.login) + '">' + U.esc(g.owner.login) + '</a>' : '<span>' + window.I18n.t('匿名') + '</span>') +
            '<span>' + U.timeAgo(g.updated_at) + '</span><span class="chip">' + (g.public ? window.I18n.t('公开') : window.I18n.t('私密')) + '</span></div></div>' +
            names.map(function (n) {
              return '<div class="section-title" style="padding-top:12px">' + window.icon('file-code', 14) + ' ' + U.esc(n) +
                '<button class="btn sm" style="margin-left:auto" data-copy="' + U.esc(n) + '">' + window.I18n.t('复制') + '</button></div>' +
                '<div class="code-wrap"><pre style="font-size:var(--code-font, 13px)" id="f-' + U.esc(n) + '"></pre></div>';
            }).join('') +
            '<div class="section-title">' + window.icon('comment', 14) + ' ' + window.I18n.t('评论') +
            (g.comments ? '（' + g.comments + '）' : '') +
            (window.Session.isLogin
              ? '<button class="btn sm" style="margin-left:auto" id="gcw">' + window.I18n.t('写评论') + '</button>' : '') +
            '</div><div id="gc"><div class="spinner"></div></div>' +
            '<button class="btn block" id="grev" style="margin-top:16px">' + window.icon('history', 14) + ' ' +
            window.I18n.t('修订历史') + '</button>';

          names.forEach(function (n) {
            var f = files[n];
            // CSS.escape 个别老 WebView 上没有：缺它整页渲染会挂，这里给个字面量兜底
            var sel = '#f-' + ((window.CSS && window.CSS.escape) ? window.CSS.escape(n) : String(n).replace(/["\\]/g, '\\$&'));
            var pre = UI.$(sel, host) || UI.$$('pre', host)[names.indexOf(n)];
            if (pre) {
              try {
                pre.innerHTML = (window.hljs ? hljs.highlightAuto(f.content || '', [f.language ? f.language.toLowerCase() : '']).value : U.esc(f.content || ''));
              } catch (e) { pre.textContent = f.content || ''; }
            }
          });
          UI.$$('[data-copy]', host).forEach(function (b) {
            b.onclick = function () { UI.copy(files[b.getAttribute('data-copy')].content || '', window.I18n.t('已复制')); };
          });

          var cw = UI.$('#gcw', host);
          if (cw) cw.onclick = function () { gistComment(ctx.id); };
          var rev = UI.$('#grev', host);
          if (rev) rev.onclick = function () { gistRevisions(g); };

          var gc = UI.$('#gc', host);
          if (!g.comments) {
            /* 没评论也留一句说明，否则「写评论」上面空一块，看不出来是什么区 */
            if (gc) gc.innerHTML = window.Session.isLogin
              ? '<div class="muted" style="padding-bottom:10px">' + window.I18n.t('还没有评论') + '</div>' : '';
          } else {
            window.API.get('/gists/' + ctx.id + '/comments', { per_page: 100 }).then(function (cr) {
              var box = UI.$('#gc', host); if (!box) return;
              var cs = cr.data || [];
              box.innerHTML = cs.length ? '<div class="list">' + cs.map(function (c) {
                return '<div class="comment">' + UI.avatar(c.user.login, c.user.avatar_url, 32) +
                  '<div class="bubble"><div class="bubble-head"><b>' + U.esc(c.user.login) + '</b><span class="muted">' + U.timeAgo(c.created_at) + '</span></div>' +
                  '<div class="bubble-body md"></div></div></div>';
              }).join('') + '</div>' : '';
              var bodies = UI.$$('.bubble-body', box);
              cs.forEach(function (c, i) { if (bodies[i]) window.MD.mount(bodies[i], c.body || ''); });
            }).catch(function () { var x = UI.$('#gc', host); if (x) x.innerHTML = ''; });
          }
          /* 菜单只有一份实现（gistMenu）：详情页右上角与列表长按走同一段代码，
             星标状态按 /gists/starred 查出来自动切换「Star / 取消 Star」。 */
          window.App.setActions([{
            icon: 'kebab-horizontal',
            onClick: function () { gistMenu(g); }
          }]);
        });
      }).catch(function (e) {
        if (epoch !== window.Router.viewEpoch) return;
        host.innerHTML = UI.errorBox(e);
      });

    }
  };

  /* ============ 我的 ============ */
  P.profile = {
    tab: 'profile',
    title: window.I18n.t('我的'),
    render: function (ctx, host) {
      if (!window.Session.isLogin) {
        /* 未登录页（按用户要求）：登录卡之外，「设置」和「关于」始终在。
           以前这里只有一个「应用设置」，而且文案是硬编码的；关于页躲着没有 ——
           「关于」本质是看版本、看仓库地址，跟登不登录没关系。 */
        host.innerHTML = U.h`<div class="page">
          <div class="card" style="padding:20px;text-align:center">
            <div class="muted mb12">${window.I18n.t('登录后查看你的仓库、Star 与动态')}</div>
            <button class="btn primary block" id="lg">${window.I18n.t('登录 GitHub')}</button>
          </div>
          <div class="section"></div>
          <div class="set-group">
            <button class="set-row" id="cc2"><span class="ico">${U.raw(window.icon('trash', 16))}</span>
              <span class="k">${L('settings.cache')}</span></button>
            <button class="set-row" id="st"><span class="ico">${U.raw(window.icon('gear', 16))}</span>
              <span class="k">${L('me.settings')}</span>${U.raw(window.icon('chevron-right', 16))}</button>
            <button class="set-row" id="ab2"><span class="ico">${U.raw(window.icon('info', 16))}</span>
              <span class="k">${L('settings.about')}</span>
              <span class="v">v${U.esc(appVer())}</span>${U.raw(window.icon('chevron-right', 16))}</button>
          </div></div>`;
        UI.$('#lg', host).onclick = function () { window.Router.go('/login'); };
        UI.$('#st', host).onclick = function () { window.Router.go('/settings'); };
        UI.$('#ab2', host).onclick = function () { about(); };
        UI.$('#cc2', host).onclick = clearCacheSheet;
        return;
      }
      var me = window.Session.user;
      var paint = function (u) {
      host.innerHTML =
        '<div class="profile-head">' +
        '<div class="profile-top">' + UI.avatar(u.login, u.avatar_url, 64) +
        '<div class="grow">' + nameCell(u, u.name || u.login) +
        '<div class="profile-login">@' + U.esc(u.login) + '</div>' +
        /* 账号数字 ID —— 跟个人主页（P.user）同一处，别只改一边。
           零件与事件都出自 nameCell/idChip/bindCopyBits，改一边两边都变。 */
        idChip(u) +
        /* 注册时间挂在 ID 下面（头像那一列的末尾）：这是「什么时候进来的」，
           属于身份信息，不该跟公司/地点一起塞到卡面下半部分去。
           日期用 U.date 的 YYYY-MM-DD，不跟别处一样说「3 年前」—— 注册时间是个
           固定事实，相对时间反而要现算。前面不带图标：这一列的字都靠左齐平，
           就它顶着一个时钟，反倒把「ID / 加入于」两行错开。 */
        (u.created_at ? '<div class="profile-joined">' + window.I18n.t('加入于 ') + U.date(u.created_at) + '</div>' : '') +
        '</div>' +
        /* 统计七项全放在头像与用户名**右侧**的两列小格子里：左边是标签、右边是数字。
           原先它们铺成两整行（仓库/收到 Star/被 Fork 一行，社交与收藏一行），
           把头像和用户名挤成孤零零一行、卡面还高。挪到右侧后卡面矮了一截，
           眼睛也能顺着「头像 → 名字 → 数字」一次读完。
           仓库数用 repoCount（/user 给 total_private_repos，只数公开会少）；
           收到 Star / 被 Fork 要把每个仓库的数字加起来，同步拿不到，
           先占位「—」，由下面 repoStarsForks() 回填。
           顺序是「标签在前、数字在后」：两列各自成列（标签右对齐、数字左对齐），
           跟在网上看的那种「仓库 5」一致。`c1` / `c2` 标的是行内第几列 ——
           第二列整体右移 14px，两组才不粘在一起；`full` 那格跨满四列并居中。 */
        '<div class="stat-grid">' +
        '<a class="c1" href="#/' + U.esc(u.login) + '?tab=followers"><span>' + L('stats.followers') + '</span><b>' + U.num(u.followers) + '</b></a>' +
        '<a class="c2" href="#/' + U.esc(u.login) + '?tab=following"><span>' + L('stats.following') + '</span><b>' + U.num(u.following) + '</b></a>' +
        '<span class="c1"><span>' + window.I18n.t('被 Fork') + '</span><b id="gotforks">—</b></span>' +
        '<a class="c2" href="#/' + U.esc(u.login) + '?tab=stars"><span>Star</span><b id="starcount">—</b></a>' +
        '<a class="c1" href="#/' + U.esc(u.login) + '?tab=repos"><span>' + L('stats.repos') + '</span><b>' + U.num(repoCount(u)) + '</b></a>' +
        '<a class="c2" href="#/gists"><span>Gist</span><b>' + U.num(gistCount(u)) + '</b></a>' +
        /* 收到 Star 不上两列：这一行独占整行、居中。它是「别人给了多少」，
           跟仓库/关注这种「我有多少」不是一类，单开一行也顺带把七项凑整齐 */
        '<span class="full"><span>' + window.I18n.t('收到 Star') + '</span><b id="gotstars">—</b></span>' +
        '</div>' +
        '</div>' +
        (u.bio ? '<div class="profile-bio">' + U.esc(u.bio) + '</div>' : '') +
        '</div>' +
        '<div class="section"></div>' +
        '<div class="set-group">' +
        '<button class="set-row" id="editprofile"><span class="ico">' + window.icon('pencil', 16) + '</span>' +
        '<span class="k">' + L('me.edit') + '</span><span class="v">' + (u.name ? '' : L('me.notSet')) + '</span>' + window.icon('chevron-right', 16) + '</button>' +
        '<button class="set-row" id="newrepo"><span class="ico">' + window.icon('plus', 16) + '</span>' +
        '<span class="k">' + L('me.newRepo') + '</span><span class="v">' + window.icon('chevron-right', 16) + '</span></button>' +
        /* 新建 Gist 紧挨新建仓库：两件事都是「我要在 GitHub 上放点东西」，
           而 Gist 的入口原先只藏在我的 Gist 列表页的浮动按钮里。 */
        '<button class="set-row" id="newgist"><span class="ico">' + window.icon('plus', 16) + '</span>' +
        '<span class="k">' + L('me.newGist') + '</span><span class="v">' + window.icon('chevron-right', 16) + '</span></button>' +
        /* 我的仓库 / Star / 议题 / 我的 PR / Gist / 组织 / 通知 / 最近动态
           原来铺成一大片，把「设置」那组挤到很下面。收进一个面板，
           页面上只留一个入口 —— 面板里仍是原来那几条 set-row，功能一个没少。
           （「数据概览」整页已按用户要求删除，不在面板里。） */
        '<button class="set-row" id="managegh"><span class="ico">' + window.icon('repo', 16) + '</span>' +
        '<span class="k">' + L('me.manage') + '</span>' +
        window.icon('chevron-right', 16) + '</button>' +
        '</div>' +
        '<div class="section"></div>' +
        '<div class="set-group">' +
          /* 清除缓存紧挨着「设置」上方：用户找它就是「我要去设置里收拾一下」，
             放同一组里比另起一组更好找。 */
          '<button class="set-row" id="clearcache"><span class="ico">' + window.icon('trash', 16) + '</span>' +
          '<span class="k">' + L('settings.cache') + '</span></button>' +
          setRow('gear', L('me.settings'), '/settings') +
          /* 「API 配额」「关于」从设置页挪到这里（设置按钮下方）：
             这两项都是打开看一眼就关的东西，不是需要来回调的设置项，
             挤在设置页里只是让那一屏更长。 */
          '<button class="set-row" id="myquota"><span class="ico">' + window.icon('graph', 16) + '</span>' +
          '<span class="k">' + L('settings.quota') + '</span>' + window.icon('chevron-right', 16) + '</button>' +
          /* 账号两行（登录自己的令牌 / 切换账号）紧贴「API 配额」下方：
             换号是「看一眼当前配额就想换个人」的顺延动作，原先吊在页面最底、
             还要滚过「关于」和整段说明才够得着。 */
          (window.Session.isLogin
            ? (window.Session.usingEmbedded
                ? '<button class="set-row" id="login"><span class="ico">' + window.icon('key', 16) + '</span>' +
                  '<span class="k">' + L('settings.loginOwn') + '</span></button>'
                : '') +
              '<button class="set-row" id="logout"><span class="ico">' + window.icon('people', 16) + '</span>' +
              '<span class="k">' + L('settings.switchAccount') + '</span>' + window.icon('chevron-right', 16) + '</button>'
            : '') +
          /* 「关于」紧跟「切换账号」下方，和上面那串不留空档 —— 它原先单独吊在
             页面最底（中间隔着整段说明），要滚过去才看得见版本号。现在整块
             入口是一条连续的行列：配额 → 切换账号 → 关于。 */
          '<button class="set-row" id="myabout"><span class="ico">' + window.icon('info', 16) + '</span>' +
          '<span class="k">' + L('settings.about') + '</span>' +
          '<span class="v">v' + U.esc(appVer()) + '</span>' + window.icon('chevron-right', 16) + '</button>' +
        '</div>' +
        /* 登录态下这一页不再留说明文字：入口就在上面那几行里，
           「切换账号怎么用」属于点开面板自己会说的事，不该占首页一整段。 */
        (window.Session.isLogin ? ''
          : '<div class="set-group"><button class="set-row" id="login">' +
            '<span class="ico">' + window.icon('key', 16) + '</span>' +
            '<span class="k">' + L('settings.login') + '</span></button></div>' +
            '<div class="set-note">' + L('settings.note.login') + '</div>');
        // data-go 由 app.js 全局委托处理
        starCount(u.login).then(function (n) {
          var el = UI.$('#starcount', host);
          if (el) el.textContent = n === null ? '—' : U.num(n);
        });
        repoStarsForks(u.login).then(function (t) {
          var a = UI.$('#gotstars', host), b = UI.$('#gotforks', host);
          if (a) a.textContent = t ? U.num(t.stars) : '—';
          if (b) b.textContent = t ? U.num(t.forks) : '—';
        });
        /* 统计行那几个数字（仓库 / 粉丝 / 关注 / Star）以前是裸 <a href="#/…">：
           浏览器自己写一条 hash 历史，routeDepth 却停在 0 —— 于是进二级列表后
           顶栏不认为「有上一层」，按返回可能直接退出。统一改走 Router.go，深度照常 +1。 */
        UI.$$('.stat-row a', host).forEach(function (a) {
          a.onclick = function (ev) {
            ev.preventDefault();
            var h = a.getAttribute('href') || '';
            if (h.indexOf('#/') === 0) window.Router.go(h.slice(1));
          };
        });
        bindCopyBits(host);
        var ep = UI.$('#editprofile', host);
        if (ep) ep.onclick = function () { editProfile(u, paint); };
        var nr = UI.$('#newrepo', host);
        if (nr) nr.onclick = function () { window.newRepo(); };
        var ng = UI.$('#newgist', host);
        if (ng) ng.onclick = function () { window.newGist(); };
        var mg = UI.$('#managegh', host);
        if (mg) mg.onclick = function () { manageGithub(u); };
        var cc = UI.$('#clearcache', host);
        if (cc) cc.onclick = clearCacheSheet;
        var qb = UI.$('#myquota', host);
        if (qb) qb.onclick = function () { quota(host); };
        var ab = UI.$('#myabout', host);
        if (ab) ab.onclick = function () { about(); };
        /* 「切换账号」和「登录自己的令牌」这两行本来就在这一页里（见上面的
           账号两行），绑定却一直挂在**设置页** render 的尾巴上 —— 那边的 HTML
           早就没有这两个 id 了，于是：我的页点切换账号毫无反应（死按钮），
           设置页那段是两个永远不执行的 if。入口在哪个页面，绑定就写在哪。 */
        var lg = UI.$('#logout', host);
        if (lg) lg.onclick = function () { accountSheet(); };
        var li = UI.$('#login', host);
        if (li) li.onclick = function () { window.Router.go('/login'); };

        /* 从「查看合集」里点进某一页后按返回：这里把面板原样再开一次。
           只认「回退」这一次渲染（Router.backNav）—— 往前走到「我的」页
           （点底栏、点首页的快捷格）不该凭空冒出这张面板。
           面板本身不写历史，所以再按一次返回只是关掉它，仍停在本页。 */
        if (manageBackTo) {
          var fromPanel = manageBackTo === u.login && window.Router && window.Router.backNav;
          manageBackTo = '';
          if (fromPanel) manageGithub(u);
        }
      };
      if (me) { paint(me); }
      /*
       * 注意这里必须判空 —— 这就是「我的」页弹
       * "Cannot read properties of null (reading 'login')" 的地方。
       *
       * paint() 第一件事就是读 u.login。以前不管 r.data 是什么都往里塞，
       * 网络层一旦把响应体弄丢（r.data 为 null），paint(null) 当场抛异常。
       * 现在：拿到用户对象才刷新；拿不到就保留已缓存的 me，
       * 连 me 都没有才显示错误 —— 无论如何不让 null 流进 paint。
       */
      // 渲染纪元：me() 回来时页面可能已被切走（登录后跳转、按返回…），
      // 那就整份丢弃 —— paint 会把整个 #view 重写成「我的」页
      // （见 Router.render 里 viewEpoch 的注释）。
      var epoch = window.Router.viewEpoch;
      return window.API.get('/user', null, { cache: 0 }).then(function (r) {
        if (epoch !== window.Router.viewEpoch) return;
        var u = r && r.data;
        if (u && typeof u === 'object') {
          window.Session.user = u;
          paint(u);
        } else if (!me) {
          host.innerHTML = UI.errorBox(new Error(window.I18n.t('用户信息读取失败')));
        }
      }).catch(function (e) {
        if (epoch !== window.Router.viewEpoch) return;
        if (!me) host.innerHTML = UI.errorBox(e);
      });
    }
  };

  /**
   * 「我的」资料卡上「收到 Star / 被 Fork」的数字：把自己名下每个仓库的
   * stargazerCount、forkCount 加总。GitHub 没有现成的聚合字段，只能翻页累加。
   *
   * 走 GraphQL 而不是 REST：只取两个计数字段，一页 100 个仓库也就几 KB；
   * REST /user/repos 一页要返回 100 个完整仓库对象（几百 KB），只为数两个数。
   * 最多 5 页（500 个仓库）—— 到顶就按已有部分报，不为了凑精确把手机拖住。
   *
   * ownerAffiliations: OWNER 只算自己名下的（不含组织和别人的）；isFork: false
   * 与 GitHub 个人页「仓库数」口径一致，fork 来的项目不算自己的产出。
   * 任何一步失败返回 null，调用方显示「—」，不写假的 0。
   */
  function repoStarsForks(login) {
    var API = window.API;
    if (!API || typeof API.graphql !== 'function') return Promise.resolve(null);
    var q = 'query($l:String!,$c:String){user(login:$l){repositories(first:100,after:$c,' +
      'ownerAffiliations:OWNER,isFork:false){pageInfo{hasNextPage endCursor}' +
      'nodes{stargazerCount forkCount}}}}';
    var acc = { stars: 0, forks: 0 };

    function page(cursor, depth) {
      return API.graphql(q, { l: String(login), c: cursor || null }).then(function (d) {
        var rs = d && d.user && d.user.repositories;
        if (!rs || !rs.nodes) throw new Error('no data');
        rs.nodes.forEach(function (n) {
          acc.stars += (n && n.stargazerCount) || 0;
          acc.forks += (n && n.forkCount) || 0;
        });
        if (rs.pageInfo && rs.pageInfo.hasNextPage && depth < 5) return page(rs.pageInfo.endCursor, depth + 1);
        return acc;
      });
    }
    return page(null, 0).catch(function () { return null; });
  }

  /* 统计某用户的 Star 总数。
     GitHub 的 /users/{login} 不含 star 计数；/starred 的 Link 响应头会给出尾页页码。
     这里按尾页反推总数：尾页满 100 则直接 *100，否则需要再取一次尾页。
     失败返回 null（界面显示 —）。 */
  function starCount(login) {
    /* 优先 GraphQL：starredRepositories 的 totalCount 就是精确总数，一次查询。
       老做法是「先取第一页拿 Link 里的最后一页页码，再取尾页数条目」——
       两个请求，而且第一页要真下载 100 个仓库对象（几百 KB）只为算个数字。
       未登录 / GraphQL 出错时原样退回老路径。 */
    var gql = null;
    try {
      if (window.API && typeof window.API.graphql === 'function' && window.Session && window.Session.isLogin) {
        gql = window.API.graphql(
          'query($l:String!){user(login:$l){starredRepositories{totalCount}}}',
          { l: String(login) }
        ).then(function (d) {
          var u = d && d.user;
          if (!u || !u.starredRepositories) throw new Error('no data');
          var n = u.starredRepositories.totalCount;
          if (typeof n !== 'number' || n < 0) throw new Error('no count');
          return n;
        });
      }
    } catch (e) { gql = null; }

    var rest = function () {
      return window.API.get('/users/' + login + '/starred', { per_page: 100, page: 1 }, { cache: 300000 })
        .then(function (r) {
          var first = (r.data || []).length;
          var lastUrl = r.link && r.link.last;
          if (!lastUrl) return first;             // 只有一页
          var m = String(lastUrl).match(/[?&]page=(\d+)/);
          if (!m) return first;
          var lastPage = +m[1];
          if (lastPage <= 1) return first;
          // 取尾页拿到最后一页的条目数，得出精确总数
          return window.API.get('/users/' + login + '/starred', { per_page: 100, page: lastPage }, { cache: 300000 })
            .then(function (r2) { return (lastPage - 1) * 100 + ((r2.data || []).length); })
            .catch(function () { return (lastPage - 1) * 100; });
        });
    };

    if (!gql) return rest().catch(function () { return null; });
    return gql['catch'](rest).catch(function () { return null; });
  }

  /**
   * 「我的」页的「清除缓存」。
   *
   * 以前只有一句「已清除」，用户看不到到底清了多少 —— 而真机上「用户数据」
   * 一直在涨，这句提示就是无从核对的。现在：先把账摊开（总计 + 各块 + 其余），
   * 清完再报「这次真正少了多少」，数字来自原生 cacheStats 前后两次读数。
   *
   * 总计用的是**系统「用户数据」同一口径**（dataDir 整棵 + 外部私有目录 + 外部缓存），
   * 面板上的总计 = 各行之和，能跟系统设置里的数字对上。
   *
   * 保留：登录状态（SecurePrefs 里的令牌）与所有设置项（白名单见 App.clearAllData）。
   */
  function clearCacheSheet() {
    var App = window.App;
    var fmt = (App && App.fmtBytes) ? App.fmtBytes : function (n) { return n + ' B'; };
    /* 「能清的」和「留着的」分开算，且两者相加必须是总计：
       app_webview 那一坨里只有 HTTP/Code/GPU 缓存能清（原生给的 webviewCache），
       Local Storage / IndexedDB 是网页存储，清了等于把设置和登录痕迹一起抹掉 ——
       所以它落在「保留」那侧，不能算进「可清理」，否则「可清理 8.6MB」清完还剩
       8.6MB，看着就像清了个寂寞。 */
    function split(st) {
      if (!st) return null;
      /* total 是原生按**系统「用户数据」同口径**量的（dataDir 整棵 + 外部私有目录
         + 外部缓存），分项只负责说明「这堆里哪些能清」。
         以前 total 是几块能数出来的自己加起来，漏了 databases / code_cache /
         filesDir 其余内容，于是面板报 6MB、系统设置写着 40MB。 */
      var total = st.total || 0;
      var reclaim = (st.webviewCache || 0) + (st.cache || 0) + (st.extCache || 0) +
        (st.apks || 0) + (st.stage || 0) + (st.probe || 0);
      /* 分项来自不同目录、总计来自整棵目录，理论上不会超过；真超了以总计为准，
         否则「保留」会算出负数 */
      if (reclaim > total) reclaim = total;
      return { keep: total - reclaim, reclaim: reclaim, total: total, st: st };
    }

    function statsHtml(st) {
      if (!st) {
        return '<div class="ch-tip" style="margin-top:10px">' +
          window.I18n.t('这台设备读不到占用明细，清除功能本身不受影响。') + '</div>';
      }
      var sum = split(st);
      var rows = [
        [window.I18n.t('网页缓存'), st.webviewCache || 0],
        [window.I18n.t('图片与临时文件'), (st.cache || 0) + (st.extCache || 0)],
        [window.I18n.t('安装包副本'), st.apks || 0],
        [window.I18n.t('下载残留'), st.stage || 0],
        [window.I18n.t('通道测速缓存'), st.probe || 0]
      ];
      /* 账要能自己加得起来：总计 = 上面五行 + 「其余应用数据」。
         以前「设置与本地存储（会保留）」是把几块拼出来的近似值，跟总计对不上，
         用户拿计算器一按就发现少了几个 MB。 */
      return '<div class="set-group" style="margin-top:6px">' +
        '<div class="set-row static" style="padding:9px 12px">' +
        '<span class="k" style="font-size:13px">' + window.I18n.t('总占用（与系统「用户数据」同口径）') + '</span>' +
        '<span class="v"><b>' + fmt(sum.total) + '</b></span></div>' +
        rows.map(function (r) {
          return '<div class="set-row static" style="padding:9px 12px">' +
            '<span class="k" style="font-size:13px">' + U.esc(r[0]) + '</span>' +
            '<span class="v">' + fmt(r[1]) + '</span></div>';
        }).join('') +
        '<div class="set-row static" style="padding:9px 12px">' +
        '<span class="k" style="font-size:13px;color:var(--fg-subtle)">' +
        window.I18n.t('其余应用数据（会保留：登录、设置、离线存储）') + '</span>' +
        '<span class="v" style="color:var(--fg-subtle)">' + fmt(sum.keep) + '</span></div>' +
        '</div>' +
        '<div class="ch-tip" style="margin-top:8px">' +
        '<span id="cc-reclaim">' + window.I18n.t('可清理') + ' <b>' + fmt(sum.reclaim) + '</b></span>' +
        '<span id="cc-keep" style="margin-left:10px;color:var(--fg-subtle)">' +
        window.I18n.t('保留') + ' ' + fmt(sum.keep) + '</span></div>';
    }

    var before = App && App.cacheStats ? App.cacheStats() : null;

    /* 面板只报账，不再写说明、也不再给勾选项：
       「清什么、保留什么」是这一屏自己就能看懂的（上面那几行逐项列着），
       再加一段文字和一枚「同时清除勾选设置」的勾选框，只是在替用户做决定。
       现在的规则只有一条：缓存清掉，登录状态与所有设置（含首页挑的仓库、
       探索页活动分类、Star 收藏夹）一律保留。 */
    var detail = '<div id="cc-stats">' + statsHtml(before) + '</div>';

    UI.sheet({
      title: window.I18n.t('清除缓存'),
      icon: 'trash',
      body: detail,
      foot: UI.sheetFoot({ ok: window.I18n.t('清除') }),
      onMount: function () {
        var root = document.getElementById('sheet-root');
        var no = root.querySelector('[data-no]');
        var yes = root.querySelector('[data-yes]');
        var statsBox = root.querySelector('#cc-stats');
        if (no) no.onclick = function () { UI.closeSheet(); };
        if (!yes) return;
        yes.onclick = function () {
          if (yes.getAttribute('data-busy') === '1') return;   // 连点两下不再清一遍
          yes.setAttribute('data-busy', '1');
          yes.classList.add('disabled');
          yes.textContent = window.I18n.t('清理中…');
          if (no) no.classList.add('disabled');

          var res = null;
          try { res = App.clearAllData(); } catch (e) {
         }

          /*
            清完**不关面板**：先把账目原地刷新成清完的样子，再报一句清了多少。
            以前是关面板 + 一句「已清除 X」，用户看不到「还剩多少」，
            也没法确认 WebView 那部分到底有没有降下来。

            WebView 的 HTTP 缓存是在 UI 线程异步清的，紧跟着读会读到旧数字。
            所以 0.4s 先报一次（数字立刻有反馈），再在 1.2s / 2.4s 各补读一次，
            只在**确实变小**时改写账目 —— 不掐一个固定时刻去猜。
          */
          function settle(st) {
            if (statsBox && statsBox.isConnected && st) statsBox.innerHTML = statsHtml(st);
          }
          setTimeout(function () {
            var a1 = App && App.cacheStats ? App.cacheStats() : null;
            settle(a1);
            var freed = (res && res.freed) || 0;
            if (before && a1) {
              var delta = (before.total || 0) - (a1.total || 0);
              if (delta > freed) freed = delta;
            }
            if (freed < 0) freed = 0;
            UI.toast(freed > 0
              ? window.I18n.t('已清除 ') + fmt(freed)
              : window.I18n.t("没有可清理的内容了"));
            yes.removeAttribute('data-busy');
            yes.classList.remove('primary');
            yes.textContent = window.I18n.t('完成');
            yes.onclick = function () { UI.closeSheet(); };
            if (no) {
              /* 清完之后「取消」已经没有意义（再点也是关掉），留一个明确的关闭口 */
              no.classList.remove('disabled');
              no.textContent = window.I18n.t('关闭');
              no.onclick = function () { UI.closeSheet(); };
            }
            var last = a1 ? (a1.total || 0) : -1;
            [800, 1200].forEach(function (d) {
              setTimeout(function () {
                var a = App && App.cacheStats ? App.cacheStats() : null;
                if (!a) return;
                if (last < 0 || (a.total || 0) < last) { last = a.total || 0; settle(a); }
              }, d);
            });
          }, 400);
        };
      }
    });
  }

  /**
   * 「查看合集」面板要不要在回到「我的」页时自动再打开一次。
   *
   * 记的是当时的登录名（换号后不能把别人的面板开给这个人）。
   * 用户在面板里点进某一页时置上，回到「我的」页时消费一次。
   *
   * 为什么需要它：面板不是路由，换页时 Router.render 一定会把弹层整叠收掉，
   * 于是在「我的仓库」按返回会落到一张光秃秃的「我的」页 —— 而用户想的是
   * 「退回上一屏」，上一屏就是那张面板。
   */
  var manageBackTo = '';

  /**
   * 「查看合集」：我的仓库 / Star / 议题 / 我的 PR / Gist / 组织 / 通知 /
   * 最近动态 —— 原来这些行直接铺在「我的」页上，把「设置」那一组顶到屏幕之外；
   * 现在收进这张面板（「数据概览」整页已删，不在此列）。
   *
   * 返回逻辑（这块唯一要小心的东西）：
   *  · 面板本身是 UI.sheet，不写历史 —— 按返回只是关面板，落回「我的」页；
   *  · 每一行**自己**先 close() 再 Router.go：面板在换页之前就已经消失，
   *    新页面上永远不会先闪一下旧面板。以前这行靠 app.js 里那条 document
   *    捕获阶段的 data-p 兜底委托来导航，面板只能等 Router.render 里的
   *    closeAllSheets 去收 —— 收是能收到，但那是「导航之后」的事，
   *    中间隔着一次渲染，屏幕上一瞬间是新页面顶着旧面板。自己关掉就没有这段。
   *    行上同时打 __bound 标记，让那条兜底委托跳过它们，同一次点击只走一遍。
   *  · 从某一行按返回：回到「我的」页，并且**把这张面板再打开一次**（见下面
   *    P.profile 里的消费逻辑）—— 返回是退回上一屏，上一屏就是面板。
   *    只在「回退」时补开（判 Router.backNav），横向点标签点到「我的」不会莫名弹层。
   *  · 「最近动态」不是路由而是另一张面板：**不关**合集面板，直接叠在上面
   *    （UI.sheet 是层栈，下层 DOM 押着不销毁），返回一次关掉动态、合集面板
   *    原样还在，正好也是「退一层」。
   */
  function manageGithub(u) {
    var login = (u && u.login) || '';
    /* 一张表驱动：icon + 文案 + 去向。path 是站内路由；run 是要开面板的动作。
       以前行是散着写的字符串拼接，加一项就得记得同时改 html 和 onMount。 */
    var ROWS = [
      { icon: 'repo', label: L('me.repos'), path: '/' + login + '?tab=repos' },
      { icon: 'star', label: L('me.stars'), path: '/' + login + '?tab=stars' },
      { icon: 'issue-opened', label: L('me.issues'), path: '/issues/mine' },
      { icon: 'git-pull-request', label: L('me.prs'), path: '/pulls/mine' },
      { icon: 'code-square', label: L('me.gists'), path: '/gists' },
      { icon: 'organization', label: L('me.orgs'), path: '/' + login + '?tab=orgs' },
      { icon: 'bell', label: L('me.notifications'), path: '/notifications' },
      /* 最近动态：官方 /users/{login}/events/public，公开接口、无需额外权限。
         和「通知」是一对——通知是「别人对我做了什么」，动态是「我做了什么」。 */
      {
        icon: 'pulse', label: window.I18n.t('最近动态'), key: 'myevents',
        run: function () { if (window.RepoTools) window.RepoTools.events(login); }
      }
    ];
    var body = '<div class="set-group">' + ROWS.map(function (r) {
      return '<button class="set-row"' + (r.key ? ' id="' + r.key + '"' : '') + (r.path ? ' data-p="' + U.esc(r.path) + '"' : '') +
        '><span class="ico">' + window.icon(r.icon, 16) + '</span>' +
        '<span class="k">' + U.esc(r.label) + '</span>' + window.icon('chevron-right', 16) + '</button>';
    }).join('') + '</div>';

    UI.sheet({
      title: L('me.manage'),
      icon: 'repo',
      body: body,
      onMount: function (b, close) {
        UI.$$('.set-row', b).forEach(function (row, i) {
          var r = ROWS[i];
          if (!r) return;
          row.__bound = true;   // 已自带 onclick，兜底委托不再插一手
          row.onclick = function () {
            if (r.path) {
              /* 进的是路由：记下「从这张面板出去的」，面板先收 ——
                 收的是 DOM，记忆留着，返回「我的」时再原样开回来 */
              manageBackTo = login;
              close();
              window.Router.go(r.path);
              return;
            }
            if (r.run) r.run();
          };
        });
      }
    });
  }

  function setRow(icon, label, path) {    return '<button class="set-row" data-p="' + U.esc(path) + '"><span class="ico">' + window.icon(icon, 16) + '</span>' +
      '<span class="k">' + U.esc(label) + '</span>' + window.icon('chevron-right', 16) + '</button>';
  }

  /* ---- 编辑资料：通过 PATCH /user 修改昵称、简介、公司、地区、博客 ---- */
  function editProfile(u, repaint) {
    // 社交账号：GitHub 存 [{provider, url}]，常见 provider 见下
    var social = {};
    (u.social_accounts || []).forEach(function (s) {
      if (s && s.provider) social[s.provider] = s.url || '';
    });
    var PROVIDERS = [
      { k: 'twitter', label: 'X / Twitter', ph: 'https://x.com/用户名' },
      { k: 'mastodon', label: 'Mastodon', ph: 'https://mastodon.social/@用户名' },
      { k: 'linkedin', label: 'LinkedIn', ph: 'https://linkedin.com/in/用户名' },
      { k: 'zhihu', label: window.I18n.t("知乎"), ph: 'https://zhihu.com/people/用户名' },
      { k: 'bilibili', label: window.I18n.t("哔哩哔哩"), ph: 'https://space.bilibili.com/UID' }
    ];

    var body =
      /* 头像：展示 + 跳网页端修改 */
      '<div class="rowflex" style="gap:12px;align-items:center;margin-bottom:14px">' +
      UI.avatar(u.login, u.avatar_url, 56) +
      '<span class="grow"><b>头像</b>' +
      '<div class="tiny muted" style="margin-top:4px">GitHub 未开放头像上传接口，需在网页端修改。</div></span>' +
      '<button class="btn sm" style="flex:none" id="ep_avatar">去修改</button></div>' +

      '<div class="form-row"><label>昵称</label>' + UI.input({ id: 'ep_name', value: u.name || '', placeholder: '显示名称' }) + '</div>' +
      '<div class="form-row"><label>简介</label><textarea class="input" id="ep_bio" rows="3" placeholder="' + window.I18n.t("一句话介绍自己") + '">' + U.esc(u.bio || '') + '</textarea></div>' +
      '<div class="form-row"><label>公司</label>' + UI.input({ id: 'ep_company', value: u.company || '', placeholder: '@company' }) + '</div>' +
      '<div class="form-row"><label>地区</label>' + UI.input({ id: 'ep_location', value: u.location || '', placeholder: '城市' }) + '</div>' +
      '<div class="form-row"><label>博客</label>' + UI.input({ id: 'ep_blog', value: u.blog || '', placeholder: 'https://' }) + '</div>' +

      '<div class="set-group-title" style="padding-left:0">社交账号</div>' +
      PROVIDERS.map(function (p) {
        return '<div class="form-row"><label>' + U.esc(p.label) + '</label>' +
          UI.input({ id: 'ep_soc_' + p.k, value: social[p.k] || '', placeholder: p.ph }) + '</div>';
      }).join('') +

      '<div class="set-group-title" style="padding-left:0">其他</div>' +
      '<label class="rowflex" style="gap:10px;padding:10px 0">' +
      '<input type="checkbox" id="ep_hire" style="width:16px;height:16px"' + (u.hireable ? ' checked' : '') + '>' +
      window.I18n.t("<span>愿意接受工作机会（显示「可雇佣」标记）</span></label>") +
      '<label class="rowflex" style="gap:10px;padding:10px 0">' +
      '<input type="checkbox" id="ep_emailvis" style="width:16px;height:16px"' + (u.email ? ' checked' : '') + '>' +
      window.I18n.t("<span>公开显示邮箱") + (u.email ? '：' + U.esc(u.email) : window.I18n.t("（未设置）")) + '</span></label>' +

      '<div class="set-note">头像与用户名暂不支持在应用内修改，GitHub 未开放对应接口。</div>';

    UI.sheet({
      title: window.I18n.t("编辑资料"),
      icon: 'pencil',
      full: true,
      body: body,
      foot: UI.sheetFoot({ ok: '保存' }),
      onMount: function (b, close) {
        var root = document.getElementById('sheet-root');
        var get = function (id) { var el = root.querySelector('#' + id); return el ? el.value : ''; };
        var chk = function (id) { var el = root.querySelector('#' + id); return !!(el && el.checked); };

        var av = root.querySelector('#ep_avatar');
        if (av) av.onclick = function () {
          var url = 'https://github.com/settings/profile';
          window.openWeb(url, window.I18n.t('更换头像'));
        };

        root.querySelector('[data-no]').onclick = function () { close(); };
        root.querySelector('[data-yes]').onclick = function () {
          // 社交账号：只提交填了内容的项
          var accounts = [];
          PROVIDERS.forEach(function (p) {
            var v = get('ep_soc_' + p.k).trim();
            if (v) accounts.push({ provider: p.k, url: v });
          });
          var payload = {
            name: get('ep_name').trim() || null,
            bio: get('ep_bio').trim() || null,
            company: get('ep_company').trim() || null,
            location: get('ep_location').trim() || null,
            blog: get('ep_blog').trim() || null,
            hireable: chk('ep_hire'),
            social_accounts: accounts
          };
          // 邮箱：留空表示不公开
          var keepEmail = chk('ep_emailvis');
          if (!keepEmail && u.email) payload.email = '';
          else if (keepEmail && u.email) payload.email = u.email;

          close();
          UI.loading(true);
          window.API.patch('/user', payload).then(function (r) {
            UI.loading(false);
            // 响应体丢了不能覆盖已有的用户对象：保存其实已经成功了，
            // 拿 null 去 repaint 只会让页面崩掉，反而看不到「已更新」
            var u2 = r && r.data;
            if (u2 && typeof u2 === 'object') {
              window.Session.user = u2;
              repaint(u2);
            }
            window.App.clearPageCache();
            UI.toast(window.I18n.t("资料已更新"));
          }).catch(function (e) {
            UI.loading(false);
            UI.toast(e.status === 404 || e.status === 403
              ? window.I18n.t("令牌权限不足，需要 user 权限才能修改资料")
              : window.I18n.t('保存失败：') + e.message);
          });
        };
      }
    });
  }

  /* ============ 设置 ============ */
  /** 语言项的当前取值：'' = 跟随系统 */
  function langText() {
    var p = '';
    try { if (window.I18n && window.I18n.pref) p = window.I18n.pref() || ''; } catch (e) {
    }
    if (p === 'en') return L('settings.lang.en');
    if (p === 'zh') return L('settings.lang.zh');
    return L('settings.lang.auto');
  }

  P.settings = {
    title: window.I18n.t('设置'),
    render: function (ctx, host) {
      /* 标题是字符串快照，Router 读它时不会重算。切语言后如果不刷，
         顶栏会一直停在旧语言。每次 render 刷一次最省事。 */
      P.settings.title = L('settings.title');
      var s = window.Store.settings || window.Store.load();
      var themeText = { auto: L('settings.appearance.auto'), light: L('settings.appearance.light'), dark: L('settings.appearance.dark') }[s.theme];
      host.innerHTML =
        '<div class="set-group">' +
        setItem('paintbrush', L('settings.appearance'), themeText, 'theme') +
        /* 背景图紧跟在主题下面：两者决定了「整个界面长什么样」，
           换主题之后顺手想换张图，不用在几个分组之间来回找。 */
        setItem('image', window.I18n.t('背景图'),
          s.bgPhoto ? window.I18n.t('自定义图片') : window.I18n.t('默认'), 'bg') +
        /* 皮肤开关紧贴主题外观下面：两者是同一件事的两个轴（明暗 / 观感），
           放一起用户不用在两处之间找。默认关 = 现有的 iOS 观感。 */
        switchItem('stack', window.I18n.t('切换界面风格'), window.App.uiStyle() === 'miuix', 'uistyle') +
        setItem('typography', L('settings.codeFont'), (s.codeFont || 13) + 'px', 'font') +
        setItem('download', window.I18n.t('下载保存位置'), dlDirText(), 'dldir') +
        setItem('device-desktop', window.I18n.t('当前形态'), window.App.deviceSummary(), 'device') +
        setItem('home', L('settings.startTab'), { home: L('settings.startTab.home'), explore: L('settings.startTab.explore'), profile: L('settings.startTab.profile') }[s.startTab], 'start') +
        /* 检测通知周期：有未读时顶栏才挂那颗铃铛，问多久问一次由这一项决定 */
        setItem('bell', window.I18n.t('检测通知周期'),
          (function () {
            var m = window.App.notifPollMinutes();
            return m ? m + ' ' + window.I18n.t('分钟') : window.I18n.t('已关闭');
          })(), 'notifpoll') +
        '</div>' +
        /*
          这里原本挂着一段 .set-note，把上面几行的字面意思又说了一遍，
          反而让设置页变成一大片灰字，按用户要求删掉了 —— 每一项都已经把
          当前取值写在右侧（「跟随系统」/「首页」/「5 分钟」），看得懂就不用注。
        */

        /*
          ═══ 这一块原来放的是「通知栏提醒」 ═══

          条目（铃铛图标 + 一行副标题）和它下面那一整段机制说明，
          已经**整块删掉** —— 按用户要求，设置页不该出现这个东西。

          ═══ 但功能一点没少 ═══

          删的只是设置页里那块 UI，后台轮询照常工作：

            · NotifWatchReceiver.isEnabled() 恒为 true，不再读任何存档值
              —— 没有入口能把它关掉，也就不存在「开关被关、功能失效」
            · setAndAllowWhileIdle + 链式调度：Doze（灭屏静置）期间也能
              被唤醒，不会像普通 setInexactRepeating 那样被推迟到几小时
              一次的维护窗口，导致锁屏期间一条通知都收不到
            · 5 分钟一轮（默认值，可在设置页或通知页菜单里改）；登录 / 加完账户 20 秒后建基线；退到后台 3 分钟
              后查一次；打开通知页立刻查一遍
            · 同一条通知只提醒一次

          换句话说：设置页里看不见它了，但它一直在跑。
        */
        '<div class="section"></div>' +
        '<div class="set-group">' +
        setItem('globe', L('settings.lang'), langText(), 'lang') +
        /* 这一行进的是「选择翻译引擎」面板（引擎管理在那块面板的第一项），
           不再直通管理面板 —— 用户想换引擎的次数远多于想改排序。 */
        setItem('globe', window.I18n.t('选择翻译引擎'), trEngineText(), 'trmgr') +
        setItem('pulse', window.I18n.t('下载通道管理'), chChannelText(), 'chmgr') +
        '</div>';
      /* 上面这串到此为止，必须自己收在分号上 —— 删掉「关于」那一组的时候
         曾经把它连成一个 `'...' + UI.$$('[data-s]', host).forEach(...)`，
         于是绑定循环在 innerHTML 赋值**之前**跑，一行都没绑上（点设置项全没反应）。 */
      UI.$$('[data-s]', host).forEach(function (b) {
        b.onclick = function () {
          var k = b.getAttribute('data-s');
          if (k === 'theme') UI.choose(L('settings.appearance'), [
            { key: 'auto', label: L('settings.appearance.auto'), icon: 'device-desktop' },
            { key: 'light', label: L('settings.appearance.light'), icon: 'sun' },
            { key: 'dark', label: L('settings.appearance.dark'), icon: 'moon' }
          ], s.theme, function (v) { window.Store.set('theme', v); window.App.applyTheme(); window.Router.reload(); });
          if (k === 'bg') return bgSheet();
          if (k === 'uistyle') {
            /* 只切皮肤，不动明暗：data-theme 保持原样，所以「深色 + Miuix」
               这种组合能独立成立。整页 reload 是为了让按钮圆角这类
               已经算过的布局跟着令牌一起换掉。 */
            var next = window.App.uiStyle() === 'miuix' ? 'ios' : 'miuix';
            window.Store.set('ui_style', next);
            window.App.applyUiStyle();
            window.Router.reload();
            return UI.toast(next === 'miuix' ? window.I18n.t('已切换到 Miuix 风格') : window.I18n.t('已切回 iOS 风格'));
          }
          if (k === 'font') UI.choose(L('settings.codeFont'), [
            { key: '12', label: window.I18n.t("小（12px）"), icon: 'typography' },
            { key: '13', label: window.I18n.t("标准（13px）"), icon: 'typography' },
            { key: '15', label: window.I18n.t("大（15px）"), icon: 'typography' },
            { key: '17', label: window.I18n.t("特大（17px）"), icon: 'typography' }
          ], String(s.codeFont), function (v) { window.Store.set('codeFont', +v); if (window.App && window.App.applyCodeFont) window.App.applyCodeFont(); UI.toast(window.I18n.t("已调整")); window.Router.reload(); });
          if (k === 'dldir') return dlDirSheet();
          if (k === 'device') {
            var info = {};
            try { if (window.NativeBridge && window.NativeBridge.deviceInfo) info = JSON.parse(window.NativeBridge.deviceInfo() || '{}') || {}; } catch (e) {
    }
            return UI.toast(window.I18n.t('设备识别：') + window.App.deviceSummary() +
              (info.screenWidthDp ? '（' + info.screenWidthDp + '×' + info.screenHeightDp + 'dp）' : ''));
          }
          if (k === 'start') UI.choose(L('settings.startTab'), [
            { key: 'home', label: L('settings.startTab.home'), icon: 'home' },
            { key: 'explore', label: L('settings.startTab.explore'), icon: 'telescope' },
            { key: 'profile', label: L('settings.startTab.profile'), icon: 'person' }
          ], s.startTab, function (v) { window.Store.set('startTab', v); window.Router.reload(); });
          if (k === 'notifpoll') return window.App.notifPollSheet();
          if (k === 'lang') { if (window.I18n && window.I18n.chooseSheet) return window.I18n.chooseSheet(); return UI.toast(window.I18n.t('当前版本不支持')); }
          if (k === 'trmgr') {
            if (window.GhTranslator && window.GhTranslator.chooseEngine) return window.GhTranslator.chooseEngine();
            return UI.toast(window.I18n.t('当前版本不支持'));
          }
          if (k === 'chmgr') {
            if (window.App && window.App.openChannelManager) return window.App.openChannelManager();
            return UI.toast(window.I18n.t('当前版本不支持'));
          }
          /* quota / about 两个入口已挪到「我的」页（设置按钮下方） */
        };
      });
    }
  };

  /**
   * 切换账号弹层。
   *
   * 为什么做成弹层而不是单独一页：切换是高频动作，走路由要多一次
   * 页面重建，而且从「我的」跳走再回来会丢滚动位置。弹层就地展开，
   * 切完直接把当前页重画一遍就行。
   *
   * 里面三件事：切换 / 删除 / 添加。退出也在这里 —— 用户的心智是
   * 「我要换个号」，而不是「我要先退出再登录」。
   */
  /**
   * 打开弹层前先把「自己」补进列表。
   *
   * 为什么需要这一步：老用户是升级安装上来的，装完没重新登录，
   * 登记时机（启动 / 登录）都可能因为各种原委没走到 —— 于是列表是空的，
   * 明明登录着却显示「还没有保存的账号」。
   *
   * 与其让用户退出再登录一遍，不如打开时就地补一次：身份明确就能补，
   * 这样不管历史原因是啥，打开即可自愈。
   */
  function ensureSelf(cb) {
    var S = window.Session;
    if (!S || !S.isLogin) { cb(); return; }
    var emb = '';
    try { emb = (window.EMBEDDED_TOKEN || '').trim(); } catch (e) {
    }
    if (S.token && S.token === emb) { cb(); return; }   // 内置那份不用登记
    /*
      必须重新拉一次身份再登记，**不能**拿内存里的 S.user 直接补。

      S.user 可能是上个账号留下的（启动时那次没拉成功、或 lastUser 缓存），
      而 S.token 已经是当前账号的 —— 两者不是同一次请求的结果。
      直接配对登记，等于把 A 的令牌绑到 B 的 login 上，
      之后在列表里点 B，切过去的其实是 A。

      拉到谁就登记谁，login 与 token 必然同源。
    */
    window.API.get('/user', null, { cache: 0, dedupe: false }).then(function (r) {
      try {
        if (r && r.data && r.data.login) { S.user = r.data; S.register(r.data); }
      } catch (e) {
    }
      cb();
    }).catch(function () { cb(); });
  }

  function accountSheet() {
    ensureSelf(function () { renderAccountSheet(); });
  }

  function renderAccountSheet() {
    var list = [];
    try { list = window.Session.refreshAccounts() || []; } catch (e) {
     list = []; }

    var curLogin = (window.Session.user && window.Session.user.login) || '';
    var onBuiltin = window.Session.usingEmbedded;

    function row(a, idx) {
      var builtin = !!a.builtin;
      var title = builtin ? window.I18n.t('内置账号') : (a.login || window.I18n.t("未知账号"));
      var sub = builtin
        ? window.I18n.t("打开即可用，无需登录")
        : ((a.name && a.name !== a.login) ? a.name : '');
      var isCur = builtin ? onBuiltin : (!onBuiltin && a.login === curLogin);
      var av = a.avatar
        ? '<img class="avatar" style="width:36px;height:36px;border-radius:50%;flex:none" src="' + U.esc(a.avatar) + '" alt="">'
        : '<div style="width:36px;height:36px;border-radius:50%;flex:none;background:var(--canvas);display:flex;align-items:center;justify-content:center">' +
          window.icon(builtin ? 'key' : 'person', 18) + '</div>';
      /* 用序号定位，不用 login 字符串：内置那份 login 是空串，
         按 login 匹配容易认错行。序号直接对应列表里的那一项。 */
      return '<button class="list-row" data-sw="' + U.esc(a.login || '') + '" data-idx="' + idx + '" data-builtin="' + (builtin ? '1' : '0') + '">' +
        av +
        '<div style="flex:1;min-width:0;text-align:left">' +
          '<div style="font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis">' + U.esc(title) + '</div>' +
          (sub ? '<div class="muted" style="font-size:12px;overflow:hidden;text-overflow:ellipsis">' + U.esc(sub) + '</div>' : '') +
        '</div>' +
        (isCur ? '<span style="color:var(--accent);flex:none">' + window.icon('check', 18) + '</span>' : '') +
        (builtin ? '' :
          '<span class="ac-del" data-del="' + U.esc(a.login || '') + '" style="flex:none;padding:6px;opacity:.55" role="button">' +
          window.icon('trash', 16) + '</span>') +
        '</button>';
    }

    var body = '<div style="display:flex;flex-direction:column;gap:6px">' +
      (list.length ? list.map(function (a, i) { return row(a, i); }).join('') : '<div class="muted" style="padding:16px;text-align:center">还没有保存的账号</div>') +
      '</div>' +
      '<button class="set-row" id="acAdd" style="margin-top:12px"><span class="ico">' + window.icon('plus', 16) +
      '</span><span class="k">添加账号</span>' + window.icon('chevron-right', 16) + '</button>' +
      '<div class="set-note">切换不会删除任何账号，令牌都留在本机，可随时切回来。</div>';

    UI.sheet({
      title: window.I18n.t("切换账号"),
      icon: 'people',
      body: body,
      foot: '<button class="btn" data-close="1">取消</button>' +
        (window.Session.isLogin && !onBuiltin
          ? '<button class="btn danger" id="acQuit">退出当前账号</button>' : '')
    });

    var root = document.getElementById('sheet-root');

    /* 删除按钮在行内，点它不能顺带触发切换 —— 先拦下来 */
    UI.$$('.ac-del', root).forEach(function (d) {
      d.onclick = function (e) {
        e.stopPropagation();
        var login = d.getAttribute('data-del');
        if (!login) return;
        UI.confirm(window.I18n.t("删除账号"), window.I18n.t("将从本机删除「") + login + window.I18n.t("」的令牌，之后需要重新登录。"), window.I18n.t('删除'), true)
          .then(function (ok) {
            if (!ok) return;
            var done = false;
            try { done = window.Session.removeAccount(login); } catch (err) {
     done = false; }
            if (!done) { UI.toast(window.I18n.t("删除失败")); return; }
            UI.toast(window.I18n.t('已删除'));
            renderAccountSheet();     // 重画弹层，列表要跟着变
            window.Router.replace('/');
          });
      };
    });

    UI.$$('[data-sw]', root).forEach(function (b) {
      b.onclick = function () {
        var login = b.getAttribute('data-sw');
        var idx = parseInt(b.getAttribute('data-idx') || '-1', 10);
        var builtin = b.getAttribute('data-builtin') === '1';
        var rec = (idx >= 0 && idx < list.length) ? list[idx] : null;

        if (builtin) return switchTo(login, true);
        if (!onBuiltin && login === curLogin) { UI.closeSheet(); return; }
        /* 优先用序号取到的令牌 —— 那一行就是屏幕上那一行的 */
        if (rec && rec.token && !rec.builtin) { switchTo(login, false, rec.token); return; }
        switchTo(login, false);
      };
    });

    var add = UI.$('#acAdd', root);
    if (add) add.onclick = function () {
      UI.closeSheet();
      window.Router.go('/login');
    };

    var quit = UI.$('#acQuit', root);
    if (quit) quit.onclick = function () {
      UI.confirm(window.I18n.t("退出当前账号"),
        window.I18n.t("退出后本机仍保存该账号，可从「切换账号」一键切回来。"), window.I18n.t("退出"), true)
        .then(function (ok) {
          if (!ok) return;
          var remembered = false;
          try { remembered = window.Session.clear(); } catch (e) {
    }
          window.App.clearPageCache();
          UI.closeSheet();
          UI.toast(remembered ? window.I18n.t("已退出，账号已保留") : window.I18n.t("已退出（本机未能记住该账号）"));
          window.Router.replace('/login');
        });
    };
  }

  /**
   * 执行切换。
   *
   * 换完令牌必须重新拉一次身份：Session.user 还是上个账号的，
   * 不重拉的话顶栏显示旧名字、内容也可能是旧的。
   * 拉完还要再判一次访问名单 —— 新账号可能在名单里。
   */
  function switchTo(login, builtin, tokenHint) {
    var ok = false;
    try {
      ok = builtin
        ? window.Session.switchToBuiltin()
        : (tokenHint ? window.Session.switchToToken(tokenHint) : window.Session.switchTo(login));
    } catch (e) {
     ok = false; }
    if (!ok) { UI.toast(window.I18n.t("切换失败：本机未能换到该账号的令牌")); return; }

    UI.loading && UI.loading(true);
    /* dedupe:false —— 切换前可能有一次 /user 还在飞，复用它拿到的就是旧身份 */
    window.API.get('/user', null, { cache: 0, dedupe: false }).then(function (r) {
      UI.loading && UI.loading(false);
      /* 换完拉一次身份，顺便校验：拉出来的不是目标账号，说明没真换过去。
         早期版本在这里不校验，切错了也提示window.I18n.t("已切换")，看着像成功其实是假的。 */
      var got = (r && r.data && r.data.login) || '';
      /*
        拉出来的不是目标账号 —— 说明这条记录**绑错了**：
        它存的令牌其实属于 got，只是被登记到了 login 名下。

        与其报个错让用户自己想办法，不如就地按真实身份改写：
        删掉这条错记录，再把当前令牌登记到真实 login 上。
        改完之后列表里就是对的了，不用重新登录一遍去恢复。
      */
      var fixed = false;
      if (!builtin && login && got && got !== login) {
        /* 删掉绑错的那条，再把当前令牌登记到真实 login 下 —— 就地自愈 */
        try { window.Session.removeAccount(login); } catch (e) {
     }
        fixed = true;
      }
      if (r && r.data && typeof r.data === 'object') {
        window.Session.user = r.data;
        try { window.Session.register(r.data); } catch (e) {
    }
        try { window.Store.set('lastUser', r.data.login); } catch (e) {
    }
      }
      UI.closeSheet();

      var who = (r && r.data && r.data.login) || window.I18n.t('内置账号');

      /* 换人了，按**真实**账号的 ID 判定（不能用点的那个 login，
         绑错时它根本不是本人） */
      var uid = r && r.data ? r.data.id : 0;
      function done() {
        if (fixed) UI.toast(window.I18n.t("这条记录绑错了令牌，已修正为 ") + who + window.I18n.t("（需用 ") + login + window.I18n.t(" 请重新登录）"));
        else UI.toast(window.I18n.t("已切换到 ") + who);
        window.Router.replace('/');
      }
      if (window.Blocklist && window.Blocklist.check) {
        window.Blocklist.check(uid).then(function (v) {
          if (v >= 2) { window.Router.replace('/'); window.App.lockView(); return; }
          done();
        }).catch(function () { done(); });
        return;
      }
      done();
    }).catch(function () {
      UI.loading && UI.loading(false);
      UI.closeSheet();
      UI.toast(window.I18n.t("已切换，但未能获取账号信息"));
      window.Router.replace('/');
    });
  }

  /* ---------- 自定义下载位置 ----------
   * Android 10 起分区存储，App 不能直接写公共存储的任意路径。
   * 默认走系统下载器写到 Download/；点「选择任意目录」由系统文件选择器授权
   * 一棵目录树（SAF），下载完成后原生层把成品搬过去，Download/ 里不留副本。
   * 下载引擎、续传、换道、SHA 校验一律不动，所以 ROM 兼容性不变。 */
  function dlDirInfo() {
    try {
      if (window.NativeBridge && typeof window.NativeBridge.getDownloadDir === 'function') {
        var o = JSON.parse(window.NativeBridge.getDownloadDir() || '{}') || {};
        var custom = o.mode === 'custom';
        return { root: o.root || 'GitLite', path: o.path || 'Download/GitLite',
                 label: o.label || '', mode: o.mode || 'download', custom: custom,
                 isDefault: o.isDefault !== false, has: true };
      }
    } catch (e) {
    }
    return { root: 'GitLite', path: 'Download/GitLite', label: '',
             mode: 'download', custom: false, isDefault: true, has: false };
  }
  /* ---- 设置页里「翻译引擎管理」「通道管理」两行的副标题 ----
   *
   * 这两块原来只能从各自的入口进：翻译引擎要先进翻译菜单，通道管理要先进
   * 下载页右上角。设置页是「所有能调的东西的总目录」，缺了它们就得靠记性。
   * 副标题不写「点进去管理」这种废话，直接给当前状态 —— 不看也知道现在
   * 第一顺位是谁、一共几条通道。
   */
  function trEngineText() {
    try {
      var T = window.GhTranslator;
      if (!T || !T._order) return '';
      var ord = T._order() || [];
      var off = (T._off && T._off()) || [];
      var first = ord.length
        ? (T._short ? T._short(ord[0]) : (((T.engines || {})[ord[0]] || {}).label || ord[0]))
        : window.I18n.t('无可用引擎');
      /* 短名 + 紧凑后缀：这一行只有一行的位置，长名字必然省成省略号，
         与其让它被截成「微软 Bing（免登…」，不如本来就只放「Bing」。 */
      /* 这一行现在叫「选择翻译引擎」，副标题就得说**现在选的是谁**：
         手动钉了一家就写「已选 X」，跟着自动协作走才写「自动优先 X」。 */
      var cur = (T._state && T._state().cur) || 'auto';
      var out = (cur && cur !== 'auto' && (T.engines || {})[cur])
        ? window.I18n.t('已选 {0}').replace('{0}', T._short ? T._short(cur) : cur)
        : window.I18n.t('自动优先 {0}').replace('{0}', first);
      if (off.length) out += window.I18n.t('· 停用 {0}').replace('{0}', off.length);
      return out;
    } catch (e) { return ''; }
  }

  /* 设置页那一行的副标题：现在只剩「固定顺序起步 + 共几条」。
     手动指定通道的功能已经移除（见 app.js 的 openChannelPicker 注释），
     所以这里不再读 getChannel —— 那套偏好连存档都删了。 */
  function chChannelText() {
    try {
      var NB = window.NativeBridge;
      if (!NB) return '';
      var list = [];
      try { list = JSON.parse(NB.channelsJson() || '[]') || []; } catch (e) {
     }
      return window.I18n.t('直连优先，慢了换道') + window.I18n.t('· 共 {0} 条').replace('{0}', list.length);
    } catch (e) { return ''; }
  }

  function dlDirText() { return dlDirInfo().path; }
  /* 「检测通知周期」面板在 app.js 的 App.notifPollSheet：设置页这一行与
     通知页的菜单项都开它，一份实现两处调用。 */

  function dlDirSheet() {
    var info = dlDirInfo();
    var body =
      '<div class="field"><label>' + window.I18n.t('当前保存位置') + '</label>' +
      '<div class="muted tiny" style="font-size:13px;line-height:1.6">' +
        '<b>' + U.esc(info.path) + '</b></div>' +
      '<div class="muted tiny" style="margin-top:8px;line-height:1.6">' +
        window.I18n.t('Android 10 起系统不允许 App 直接写公共存储的任意位置。默认由系统下载器写到 Download/；选择任意目录后，软件会在下载完成时把成品搬到你授权的目录，Download/ 里不再留副本。') +
      '</div></div>' +
      '<div class="section"></div>' +
      '<div class="set-group">' +
        '<button class="set-row" id="dldir-pick">' +
          window.icon('folder', 16) + '<span class="k">' + window.I18n.t('选择任意目录…') +
          '</span><span class="v">' + window.I18n.t('系统文件选择器') + '</span></button>' +
        '<button class="set-row" id="dldir-reset">' +
          window.icon('history', 16) + '<span class="k">' + window.I18n.t('恢复默认') +
          '</span><span class="v">Download/GitLite</span></button>' +
      '</div>' +
      '<div class="section"></div>' +
      '<div class="field"><label>' + window.I18n.t('或：改用 Download/ 下的文件夹名') + '</label>' +
      UI.input({ id: 'dldir-name', type: 'text', maxlength: 32, placeholder: 'GitLite',
        value: info.custom || info.isDefault ? '' : info.root }) +
      '<div class="muted tiny" style="margin-top:8px;line-height:1.55">' +
        window.I18n.t('留空即回到 Download/GitLite。只允许单层文件夹名；斜杠、句点和控制字符会被去掉，最长 32 字。改位置前的旧文件仍留在原文件夹。') +
      '</div></div>';
    UI.sheet({
      title: window.I18n.t('下载保存位置'), body: body,
      foot: UI.sheetFoot({ ok: '保存' }),
      onMount: function () {
        var root = document.getElementById('sheet-root');
        if (!root) return;
        var input = root.querySelector('#dldir-name');
        var no = root.querySelector('[data-no]'), yes = root.querySelector('[data-yes]');
        var reset = root.querySelector('#dldir-reset');
        var pick = root.querySelector('#dldir-pick');
        function save(v) {
          if (!info.has) { UI.toast(window.I18n.t('当前环境不支持')); return; }
          try { window.NativeBridge.setDownloadDir(v); } catch (e) {
    }
          UI.closeSheet();
          window.Router.reload();
          UI.toast(window.I18n.t('下载位置已保存'));
        }
        if (no) no.onclick = function () { UI.closeSheet(); };
        if (yes) yes.onclick = function () { save(input ? input.value : ''); };
        if (reset) reset.onclick = function () { save(''); };
        if (pick) pick.onclick = function () {
          UI.closeSheet();
          try {
            if (window.NativeBridge && window.NativeBridge.pickDownloadDir) {
              window.NativeBridge.pickDownloadDir();
              UI.toast(window.I18n.t('选好目录后自动生效'));
            } else {
              UI.toast(window.I18n.t('当前环境不支持'));
            }
          } catch (e) {
    }
        };
        if (input) input.onkeydown = function (e) {
          if (e.key === 'Enter') { e.preventDefault(); save(input.value); }
        };
      }
    });
  }

  /**
   * 设置页的「背景图」面板。
   *
   * 只有两件事：从文件选择器挑一张、恢复默认。图片的处理与存放全在
   * App.pickBackground（原生缩图 → IndexedDB），这里只管交互。
   *
   * 为什么换完要 Router.reload()：设置项右侧写的是「默认 / 自定义图片」，
   * 它是 render 时算的快照，不重画就还挂着旧值。
   */
  function bgSheet() {
    var on = !!window.Store.get('bgPhoto');
    var body =
      '<div class="set-group" style="margin-top:6px">' +
        '<button class="set-row" id="bg-pick">' + window.icon('image', 16) +
          '<span class="k">' + window.I18n.t('选择本地图片') + '</span>' +
          '<span class="v">' + window.I18n.t('文件') + '</span></button>' +
        (on ? '<button class="set-row" id="bg-reset">' + window.icon('history', 16) +
          '<span class="k">' + window.I18n.t('恢复默认背景') + '</span></button>' : '') +
        '</div>';
    UI.sheet({
      title: window.I18n.t('背景图'), icon: 'image', body: body,
      foot: UI.sheetFoot({ cancel: window.I18n.t('关闭') }),
      onMount: function () {
        var root = document.getElementById('sheet-root');
        if (!root) return;
        var no = root.querySelector('[data-no]');
        if (no) no.onclick = function () { UI.closeSheet(); };
        var pick = root.querySelector('#bg-pick');
        var reset = root.querySelector('#bg-reset');
        if (pick) pick.onclick = function () {
          if (pick.getAttribute('data-busy') === '1') return;   // 连点两下别开两个选择器
          if (!window.API || !window.API.canPickDoc()) { UI.toast(window.I18n.t('当前环境不支持选择图片')); return; }
          pick.setAttribute('data-busy', '1');
          var kEl = pick.querySelector('.k');
          var old = kEl.textContent;
          kEl.textContent = window.I18n.t('处理中…');
          window.App.pickBackground().then(function (ok) {
            pick.removeAttribute('data-busy');
            kEl.textContent = old;
            if (!ok) return;                   // 选择器里点了返回，不用报「失败」
            UI.closeSheet();
            window.Router.reload();
            UI.toast(window.I18n.t('背景图已更换'));
          }).catch(function (e) {
            pick.removeAttribute('data-busy');
            kEl.textContent = old;
            UI.toast(window.I18n.t('换背景图失败：') + ((e && e.message) || ''));
          });
        };
        if (reset) reset.onclick = function () {
          window.App.clearBackground().then(function () {
            UI.closeSheet();
            window.Router.reload();
            UI.toast(window.I18n.t('已恢复默认背景'));
          });
        };
      }
    });
  }

  /* 带 value 的行统一加 kv 类：左边标题不换行、右边取值单行省略。
     以前两者都是自由换行，标题一长（「翻译引擎管理」六个字）再加一段长副标题，
     一行就被挤成两行，整组设置的高度还会跟着跳。 */
  /* 带开关的设置行：右侧是开关本体，没有 chevron（点整行 = 拨开关）。 */
  function switchItem(icon, label, on, key) {
    return '<button class="set-row kv" data-s="' + key + '">' +
      '<span class="ico">' + window.icon(icon, 16) + '</span>' +
      '<span class="k">' + U.esc(label) + '</span>' +
      '<span class="sw' + (on ? ' on' : '') + '" role="switch" aria-checked="' + (on ? 'true' : 'false') + '"><i></i></span>' +
      '</button>';
  }

  function setItem(icon, label, value, key) {
    return '<button class="set-row kv" data-s="' + key + '">' +
      '<span class="ico">' + window.icon(icon, 16) + '</span>' +
      '<span class="k">' + U.esc(label) + '</span>' +
      (value ? '<span class="v" title="' + U.esc(value) + '">' + U.esc(value) + '</span>' : '') +
      window.icon('chevron-right', 16) + '</button>';
  }

  function quota(host) {
    /* GraphQL 点数：另一套配额（按「点」算，5000 点/小时），REST 的
       /rate_limit 里看不到它，只能问 GraphQL 自己。未登录时跳过 ——
       GraphQL 本来就要令牌。 */
    var gqlP = window.Session && Session.token
      ? window.API.graphql('query{rateLimit{limit remaining resetAt cost}}')
          .then(function (d) { return (d && d.rateLimit) || null; })
          .catch(function () { return null; })
      : Promise.resolve(null);
    Promise.all([window.API.rateLimit(), gqlP]).then(function (both) {
      var r = both[0], g = both[1];
      /* 官方 /rate_limit 同时给 rate（主接口）和 resources.core，两者一般一样；
         以前只读 .rate，一旦那个字段缺失（或代理层裁过响应）就只弹一句
         「无法获取配额」，面板连标题都不出 —— 用户看到的是「点了没反应」。
         现在按 rate → resources.core 依次兜底。 */
      var d = (r.data && (r.data.rate || (r.data.resources && r.data.resources.core)));
      if (!d || d.limit == null) return UI.toast(window.I18n.t("无法获取配额"));
      UI.sheet({
        title: window.I18n.t("API 配额"),
        body: '<div class="card" style="padding:14px">' +
          '<div class="rowflex" style="justify-content:space-between"><span>核心接口</span><b>' + d.remaining + ' / ' + d.limit + '</b></div>' +
          '<div class="skel" style="height:6px;margin:10px 0;border-radius:3px;position:relative;overflow:hidden">' +
          '<span style="position:absolute;left:0;top:0;bottom:0;width:' + (d.remaining / d.limit * 100) + '%;background:var(--success)"></span></div>' +
          '<div class="tiny muted">重置时间：' + new Date(d.reset * 1000).toLocaleString() + '</div>' +
          '</div>' +
          (g ? '<div class="card" style="padding:14px;margin-top:10px">' +
            '<div class="rowflex" style="justify-content:space-between"><span>GraphQL 点数</span><b>' + g.remaining + ' / ' + g.limit + '</b></div>' +
            '<div class="skel" style="height:6px;margin:10px 0;border-radius:3px;position:relative;overflow:hidden">' +
            '<span style="position:absolute;left:0;top:0;bottom:0;width:' + (g.limit ? (g.remaining / g.limit * 100) : 0) + '%;background:var(--attention)"></span></div>' +
            '<div class="tiny muted">重置时间：' + (g.resetAt ? new Date(g.resetAt).toLocaleString() : '—') + '　本次查询花费 ' + (g.cost || 0) + ' 点</div>' +
            '</div>' : '') +
          '<div class="muted tiny" style="padding:0 4px">未登录时每小时 60 次；登录后提升至每小时 5000 次。搜索接口另有独立配额，GraphQL 按「点」另算。</div>'
      });
    });
  }

  /** 当前版本号，统一走这条：原生桥优先，取不到再退回内置常量，绝不返回空 */
  function appVer() {
    var v = '';
    try {
      if (window.NativeBridge && typeof window.NativeBridge.appVersion === 'function') {
        v = String(window.NativeBridge.appVersion() || '');
      }
    } catch (e) {
    }
    if (!v) {
      try { if (window.Native && window.Native.appVersion) v = String(window.Native.appVersion() || ''); } catch (e) {
    }
    }
    if (!v) { try { v = String(window.API.appVersion() || ''); } catch (e) {
    } }
    return v.replace(/^v/i, '') || '1.1.2';
  }


  /* 原来这里有一组作者信息（QQ 群、项目主页、问题反馈、TIPS 链接）以及
     配套的 openLink / copyText 两个小工具。「关于」页按前面的要求精简成
     只留版本信息之后，这个对象和两个函数都已经没有任何调用方 —— 留着只会
     把「项目主页」这类已经不再维护的地址继续摆在那儿，一并删掉。 */

  /**
   * 「关于 GitLite」—— 介绍这款软件。
   *
   * 之前这里点了没反应：函数里用了 `ver`，而那是设置页 render 里的局部变量，
   * 在这里根本不存在，一点就抛 ReferenceError，整段弹层都建不出来。
   * 现在版本号统一由 appVer() 取，不依赖任何外部局部变量。
   */
  /* ============================================================
   * 关于页的「版本检测」
   * ------------------------------------------------------------
   * 打开面板就问一次 /releases/latest，拿仓库最新发布的 tag 跟本地版本号比：
   *   · 不一致 → 面板里给出这一版 APK 的下载地址（可复制、长按也能复制），
   *     点一下直接用原生 DownloadManager 在本应用内下载，不再把人踹去浏览器；
   *   · 一致   → 只写「已是最新版」，不给任何可点的东西（没东西可下）。
   *
   * 为什么不用内置令牌去问：这是公开仓库，匿名读就够了；带着令牌反而会让
   * 未登录用户也发一次带凭据的请求，没必要。
   * ============================================================ */
  function aboutCheckLatest() {
    var box = document.getElementById('about-check');
    var sec = document.getElementById('about-check-sec');
    if (!box) return;
    var REPO_SLUG = 'lhj3432/Gitlite';
    var t = function (k) { return window.I18n.t(k); };
    var local = String(appVer() || '').replace(/^v/i, '').trim();

    /* 过程提示用全局 toast，而不是只在面板里写字：
       点开关于页就切走、或者检测还没回来就把面板关了，提示照样跟着人走。
       四个状态各一句 —— 开始 / 有新版本 / 已是最新 / 失败。 */
    UI.toast(t('正在检测更新…'));

    /* 显形：只有「确实有新版」和「检测失败（给重试）」两种情况会动这块地方 */
    function show(html) {
      box.innerHTML = html;
      box.hidden = false;
      if (sec) sec.hidden = false;
    }
    function hideAll() {
      box.innerHTML = '';
      box.hidden = true;
      if (sec) sec.hidden = true;
    }

    function rowLink(text, url, isApk, ver) {
      return U.h`<div class="set-row" id="about-dl">
        <button class="btn primary" id="about-dlbtn" style="flex:1;min-height:38px">
          ${U.raw(window.icon('download', 16))}<span style="margin-left:6px">${text}</span>
        </button>
        <span class="ico" id="about-copy" role="button" aria-label="${t('复制链接')}"
          style="padding:8px;cursor:pointer" title="${t('复制链接')}">
          ${U.raw(window.icon('copy', 16))}
        </span>
      </div>`;
    }

    function bindDownload(url, isApk, ver) {
      var dl = document.getElementById('about-dlbtn');
      var cp = document.getElementById('about-copy');
      var copyLink = function () {
        try {
          if (window.NativeBridge && NativeBridge.copy) NativeBridge.copy(url);
          else UI.copy(url, t('链接已复制'));
        } catch (e) {
          try { UI.copy(url, t('链接已复制')); } catch (e2) {}
        }
      };
      if (cp) {
        cp.onclick = function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          copyLink();
        };
      }
      if (!dl) return;
      dl.onclick = function () {
        if (!isApk) {
          UI.closeSheet();
          window.openWeb(url);
          return;
        }
        /* 下载走统一入口：成功/失败的提示、桥上降级都在 api.js 里 */
        window.Native.downloadFile(url, 'GitLite-' + ver + '-arm64-v8a.apk',
          { failText: t('下载失败，检查网络或存储权限') });
      };
      var row = document.getElementById('about-dl');
      if (row) {
        row.oncontextmenu = function (ev) {
          ev.preventDefault();
          copyLink();
          return false;
        };
      }
    }

    /* 取数：**只用官方 api.github.com**（opts.official 关掉通道轮换），
       已登录则自动带令牌（不再 anonymous）—— 带上令牌是 5000/小时，
       匿名只有 60/小时，一刷新就撞限流，检测会莫名其妙变成「失败」。
       8 秒不回就当官方这次不可用：宁可什么都不显示，也不拿代理的缓存
       数据去和本地版本比（那会误报「有新版本」）。 */
    window.API.get('/repos/' + REPO_SLUG + '/releases/latest', null,
      { cache: 60000, cap: 8000, official: true })
      .then(function (r) {
        var rel = (r && r.data) || {};
        var tag = String(rel.tag_name || '').trim();
        var ver = tag.replace(/^v/i, '');
        if (!ver) { hideAll(); UI.toast(t('检测更新失败，请稍后再试')); return; }
        /* 本地不比线上旧就什么都不显示：相等不用提示，本地更高（自编译测试版）
           提示「有新版」是错的；但成没成功得让人知道，所以用一句 toast 交代。 */
        if (verCmp(local, ver) >= 0) {
          hideAll();
          UI.toast(window.tf('已是最新版 {ver}', { ver: local || ver }));
          return;
        }
        var assets = Array.isArray(rel.assets) ? rel.assets : [];
        var apk = null;
        for (var i = 0; i < assets.length; i++) {
          var an = String(assets[i] && assets[i].name || '');
          if (/\.apk$/i.test(an) && /arm64-v8a/i.test(an)) { apk = assets[i]; break; }
        }
        if (!apk) {
          for (var j = 0; j < assets.length; j++) {
            if (/\.apk$/i.test(String(assets[j] && assets[j].name || ''))) { apk = assets[j]; break; }
          }
        }
        var isApk = !!apk;
        var url = apk
          ? (apk.browser_download_url || ('https://github.com/' + REPO_SLUG + '/releases/download/' + tag + '/' + apk.name))
          : (rel.html_url || ('https://github.com/' + REPO_SLUG + '/releases/latest'));
        UI.toast(window.tf('发现新版本 {ver}', { ver: ver }));
        show(U.kv(t('最新版本'), 'v' + ver) +
          rowLink(isApk ? t("下载最新版") : t("打开发布页"), url, isApk, ver));
        bindDownload(url, isApk, ver);
      })
      .catch(function () {
        UI.toast(t('检测更新失败，请稍后再试'));
        /* 面板里也留一行可点的重试：不然用户只能反复开关面板。
           文案只讲事实，不猜版本，也不给假链接。 */
        show(U.h`<button class="set-row" id="about-retry">
            <span class="ico">${U.raw(window.icon('sync', 16))}</span>
            <span class="k">${t('检测更新失败，点此重试')}</span>
          </button>`);
        var rb = document.getElementById('about-retry');
        if (rb) rb.onclick = function () { hideAll(); aboutCheckLatest(); };
      });
  }

  /** 比较两个版本号（1.2.44 这种）：a>b 返回 1，相等 0，a<b 返回 -1 */
  function verCmp(a, b) {
    var pa = String(a || '').split(/[.+-]/), pb = String(b || '').split(/[.+-]/);
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var x = parseInt(pa[i], 10), y = parseInt(pb[i], 10);
      if (isNaN(x)) x = 0;
      if (isNaN(y)) y = 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  /* 关于页：按用户要求只保留「基础版本信息」。
     原来那一页堆了开源地址、QQ 群、赞赏码、反馈入口、源码指纹 / 签名指纹表、
     错误日志入口和一整段说明文字 —— 全部去掉，现在只有应用名、版本号与仓库地址；
     包名这行按后续要求也去掉了（版本检测那一段另算）。 */
  function about() {
    /* 行模板统一用 U.kv（.set-row.static.kv）：以前这里自己拼「k +
       margin-left:auto 的 v」，既不遵守省略规则，也和设置页同类行不一样。 */
    var REPO = 'https://github.com/lhj3432/Gitlite';
    UI.sheet({
      title: window.I18n.t("关于 GitLite"),
      /* 整块走同一个模板：标题区、键值组、检测区、仓库链接。
         以前是七八段字符串相加，每个区块各自写 style，改个间距要找三处。 */
      body: U.h`<div class="center" style="padding:14px 0 8px">
          <div style="display:flex;justify-content:center;color:var(--fg)">${U.raw(window.icon('mark-github', 52))}</div>
          <div style="font-size:20px;font-weight:600;margin-top:12px">GitLite</div>
          <div class="muted tiny" style="margin-top:4px">v${appVer()}</div>
        </div>
        <div class="section"></div>
        <div class="set-group">
          <div class="set-row static kv"><span class="k">${window.I18n.t("版本号")}</span>
            <span class="v">v${appVer()}</span></div>
        </div>
        <!-- 版本检测：默认不占位，检出比本地新的版本才显形（见 aboutCheckLatest） -->
        <div class="section" id="about-check-sec" hidden></div>
        <div class="set-group" id="about-check" hidden></div>
        <div class="set-group" style="margin-top:10px">
          <button class="set-row" id="about-repo">
            <span class="ico">${U.raw(window.icon('mark-github', 16))}</span>
            <span class="k">${window.I18n.t("仓库地址")}</span>
            <span class="v" title="${REPO}">${REPO.replace('https://github.com/', '')}</span>
          </button>
        </div>`,
      onMount: function () {
        aboutCheckLatest();
        var b = document.getElementById('about-repo');
        if (!b) return;
        b.onclick = function () {
          /* 站内打开：这条链接指向的就是本应用自己的仓库，没必要把人踹到
             系统浏览器再回来。先收面板再走路由，否则面板会浮在仓库页上面
             （sheet 是 fixed 层，Router 切页不会自动关它）。 */
          UI.closeSheet();
          if (window.Router && window.Router.go) window.Router.go('/lhj3432/Gitlite');
          else location.hash = '#/lhj3432/Gitlite';
        };
        /* 长按复制链接：和仓库页「复制克隆地址」一个手感 */
        b.oncontextmenu = function (ev) {
          ev.preventDefault();
          if (window.NativeBridge && NativeBridge.copy) NativeBridge.copy(REPO);
          else UI.copy(REPO, window.I18n.t('链接已复制'));
          return false;
        };
      }
    });
  }
})();
