/* ============================================================
 * page-home.js — 登录、首页动态、通知、搜索、探索
 * ============================================================ */
(function () {
  'use strict';
  var U = window.Util, UI = window.UI, P = (window.Pages = window.Pages || {});

  /* ================= 登录 ================= */
  P.login = {
    noTab: true,
    title: function () { return window.I18n.t('登录'); },
    render: function (ctx, host) {
      var redirect = ctx.query.redirect || '/';
      host.innerHTML =
        '<div class="login-wrap">' +
        '<div class="login-logo">' + window.icon('mark-github', 64) + '</div>' +
        '<div class="login-title">GitLite</div>' +
        window.I18n.t('<div class="login-sub">使用 GitHub 账号登录，畅享完整的仓库与协作功能</div>') +
        '<div class="login-card">' +
        UI.field({
          label: window.I18n.t('个人访问令牌（Personal Access Token）'),
          control: '<div class="tk-wrap">' +
            UI.input({ id: 'tk', type: 'password', placeholder: window.I18n.t('ghp_xxxxxxxxxxxx 或 github_pat_xxxx'),
              autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', attrs: 'spellcheck="false"' }) +
            '<button type="button" class="tk-eye" id="tkeye" aria-label="' + window.I18n.t("显示令牌") + '">' + window.icon('eye-closed', 16) + '</button>' +
            '</div>',
          hint: window.I18n.t('令牌仅保存在本机加密存储中，不会上传任何服务器。')
        }) +
        window.I18n.t('<button class="btn primary block lg" id="go">登录</button>') +
        '<button class="btn block mt12" id="create">' + window.icon('plus', 15) + window.I18n.t(' 在 GitHub 官网创建 Token</button>') +
        '</div>' +
        '<div class="login-alt">' +
        window.I18n.t('<button id="how">如何获取令牌？</button> · <button id="dev">设备码登录</button> · <button id="skip">先随便看看</button>') +
        '</div></div>';

      // 记住上次用过的令牌：输入框自动回填，直接点登录即可
      /* 三个来源按优先级：内存里已恢复的 → 当前生效的 → 记住的那份。
         少了最后一个，退出登录后再打开登录页就填不出来（内存那份没落地）。 */
      /* 再加一档兜底：三处全空时才真没有。
         顺序是「内存 → 当前生效 → 记住的那份」：内存最快也最可靠
         （退出后立刻跳到这里时，存储那两处可能还没落定）。 */
      var savedTok = window.Session.savedToken || window.Native.getToken() || window.Native.getSavedToken();
      if (savedTok) {
        UI.$('#tk', host).value = savedTok;
        UI.$('#go', host).textContent = window.I18n.t("使用上次的令牌登录");
        var forget = document.createElement('button');
        forget.className = 'btn block mt12';
        forget.id = 'forget';
        forget.textContent = window.I18n.t('忘记此令牌');
        UI.$('#create', host).parentNode.insertBefore(forget, UI.$('#create', host));
        forget.onclick = function () {
          UI.confirm(window.I18n.t('忘记此令牌'), window.I18n.t("将删除本机保存的令牌。下次登录需要重新粘贴。"), window.I18n.t('删除'), true).then(function (ok) {
            if (!ok) return;
            window.Session.forget();
            UI.toast(window.I18n.t("已清除保存的令牌"));
            UI.$('#tk', host).value = '';
            UI.$('#go', host).textContent = window.I18n.t('登录');
            var f = UI.$('#forget', host);
            if (f) f.remove();
          });
        };
      }

      // 明文/隐藏 切换：默认隐藏（圆点），点眼睛图标才显示明文
      var tkInput = UI.$('#tk', host);
      var eyeBtn = UI.$('#tkeye', host);
      var setEye = function (shown) {
        tkInput.type = shown ? 'text' : 'password';
        eyeBtn.innerHTML = window.icon(shown ? 'eye' : 'eye-closed', 16);
        eyeBtn.setAttribute('aria-label', shown ? window.I18n.t("隐藏令牌") : window.I18n.t("显示令牌"));
        eyeBtn.classList.toggle('on', shown);
      };
      eyeBtn.onclick = function () { setEye(tkInput.type === 'password'); };
      setEye(false);

      UI.$('#go', host).onclick = function () {
        var t = UI.$('#tk', host).value.trim();
        if (!t) return UI.toast(window.I18n.t("请输入令牌"));
        UI.loading(true);
        window.Session.setToken(t);
        window.API.me().then(function (r) {
          UI.loading(false);
          if (!r.data || !r.data.login) throw new Error('bad');
          window.Session.user = r.data;
          window.Store.set('lastUser', r.data.login);
          /* 登记进账号串，供「切换账号」列出 */
          try { window.Session.register(r.data); } catch (e) {
    }
          UI.toast(window.I18n.t('欢迎回来，') + r.data.login);
          window.Router.replace(redirect);
        }).catch(function (e) {
          UI.loading(false);
          /* 登录失败要用 forget 而不是 clear：
             clear 会「记住」这份令牌，可它刚被证明是坏的（401/无效），
             记住它等于下次一进来就回填一个登不进去的令牌。 */
          window.Session.forget();

          UI.toast(e.status === 401 ? window.I18n.t('令牌无效或已过期') : (window.I18n.t('登录失败：') + e.message));
        });
      };
      UI.$('#create', host).onclick = function () {
        UI.sheet({
          title: window.I18n.t('创建访问令牌'),
          icon: 'key',
          body: '<div style="font-size:14px;line-height:1.75">' +
            window.I18n.t("<p>将在<b>系统浏览器</b>中打开 GitHub 的令牌创建页，按下面步骤操作：</p>") +
            window.I18n.t('<p>1. 页面底部 <b>Note</b> 随便填个名字，例如 <span class="mono">GitLite</span></p>') +
            window.I18n.t("<p>2. <b>Expiration</b> 建议选 90 天或 No expiration</p>") +
            window.I18n.t("<p>3. 勾选权限（本应用需要这些）：</p>") +
            '<p class="mono tiny" style="background:var(--field);padding:10px;border-radius:6px">' +
            window.I18n.t("repo（仓库读写）<br>workflow（Actions）<br>read:org（组织）<br>gist（代码片段）<br>user（资料与关注）<br>notifications（通知）</p>") +
            window.I18n.t('<p>4. 点 <b>Generate token</b>，复制生成的 <span class="mono">ghp_...</span></p>') +
            window.I18n.t("<p>5. 返回本页，粘贴到输入框并登录。</p>") +
            window.I18n.t('<div class="set-note">令牌只保存在本机加密存储中，不会上传。下次打开会自动回填。</div></div>'),
          foot: window.I18n.t('<button class="btn" data-close="1">稍后</button><button class="btn primary" id="createGo">立即前往创建</button>'),
          onMount: function () {
            UI.$('#createGo').onclick = function () {
              UI.closeSheet();
              // GitHub 官方令牌创建页：默认带好 note 与所需 scope，减少手填
              var scopes = 'repo,workflow,read:org,gist,user,notifications';
              var url = 'https://github.com/settings/tokens/new?description=GitLite&scopes=' + encodeURIComponent(scopes);
              window.Native.openInApp(url, window.I18n.t('创建访问令牌'), { confirm: false });
              UI.toast(window.I18n.t("创建完成后复制令牌，回到这里粘贴"));
            };
          }
        });
      };
      UI.$('#how', host).onclick = function () {
        UI.sheet({
          title: window.I18n.t("获取访问令牌"),
          body: '<div style="font-size:14px;line-height:1.75">' +
            window.I18n.t("<p>1. 在浏览器中打开 GitHub → <b>Settings</b> → <b>Developer settings</b> → <b>Personal access tokens</b> → <b>Tokens (classic)</b></p>") +
            window.I18n.t("<p>2. 点击 <b>Generate new token (classic)</b>，勾选以下权限：</p>") +
            '<p class="mono tiny" style="background:var(--field);padding:10px;border-radius:6px">' +
            window.I18n.t("repo（仓库读写）<br>workflow（Actions）<br>read:org（组织）<br>gist（代码片段）<br>user:follow / read:user（资料与关注）<br>notifications（通知）</p>") +
            window.I18n.t("<p>3. 生成后复制令牌，粘贴到上方输入框。</p></div>"),
          /* 只有一枚按钮：内置浏览器没了，「应用内打开 / 用系统浏览器打开」
             这个二选一本身就不存在了。 */
          foot: window.I18n.t('<button class="btn primary" id="open">用系统浏览器打开</button>'),
          onMount: function () {
            var target = 'https://github.com/settings/tokens/new?description=GitLite&scopes=' + encodeURIComponent('repo,workflow,read:org,gist,user,notifications');
            UI.$('#open').onclick = function () {
              UI.closeSheet();
              window.Native.openInApp(target, window.I18n.t('创建访问令牌'), { confirm: false });
            };
          }
        });
      };
      UI.$('#dev', host).onclick = function () { deviceFlow(host, redirect); };
      UI.$('#skip', host).onclick = function () {
        window.Session.clear();
        UI.toast(window.I18n.t("已进入浏览模式（部分功能受限）"));
        window.Router.replace('/');
      };
    }
  };

  function deviceFlow(host, redirect) {
    UI.sheet({
      title: window.I18n.t("设备码登录"),
      body: window.I18n.t('<p class="muted tiny">需要你自己的 OAuth App Client ID（OAuth Apps → 勾选 Enable Device Flow）。') +
        window.I18n.t("授权后应用会自动换取访问令牌。</p>") +
        UI.field({ label: 'Client ID',
          control: UI.input({ id: 'cid', placeholder: 'Iv1.xxxxxxxxxxxxxxxx' }) }) +
        '<div id="dfbox"></div>',
      foot: window.I18n.t('<button class="btn primary" id="start">开始授权</button>'),
      onMount: function () {
        UI.$('#start').onclick = function () {
          var cid = UI.$('#cid').value.trim();
          if (!cid) return UI.toast(window.I18n.t("请填写 Client ID"));
          var box = UI.$('#dfbox');
          box.innerHTML = '<div class="center mt12"><div class="spinner"></div></div>';
          postForm('https://github.com/login/device/code', { client_id: cid, scope: 'repo,read:org,gist,user,workflow,notifications' })
            .then(function (r) {
              if (!r.access_token) throw new Error(JSON.stringify(r));
              window.Session.setToken(r.access_token);
              UI.closeSheet();
              window.API.me().then(function (m) {
                window.Session.user = m.data; window.Store.set('lastUser', m.data.login);
                UI.toast(window.I18n.t('登录成功')); window.Router.replace(redirect);
              }).catch(function () { window.Router.replace(redirect); });
            })
            .catch(function (e) {
              box.innerHTML = '<div class="center mt12" style="font-size:13px">' +
                window.I18n.t('<div style="margin-bottom:8px">请在浏览器中打开下方地址并输入设备码完成授权：</div>') +
                '<div class="mono" style="font-size:20px;letter-spacing:2px">' + (e.user_code || '----') + '</div>' +
                window.I18n.t('<button class="btn mt12" id="opendev">打开 ') + U.esc(e.verify || 'github.com/login/device') + '</button>' +
                window.I18n.t('<div class="muted tiny mt12">完成后请重新点击「开始授权」。错误信息：') + U.esc(e.message || '') + '</div></div>';
              if (e.verify) UI.$('#opendev').onclick = function () {
                window.openWeb(e.verify);
              };
            });
        };
      }
    });
  }

  // 设备码轮询（简化：直接提示用户授权后重试换取令牌）
  function postForm(url, data) {
    var body = Object.keys(data).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(data[k]); }).join('&');
    if (window.NativeBridge && typeof window.NativeBridge.http === 'function') {
      return window.Native.http('POST', url, body, { 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' })
        .then(function (res) { var d = null; try { d = JSON.parse(res.body); } catch (e) {
    } return d || {}; });
    }
    return fetch(url, { method: 'POST', headers: { 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
      .then(function (r) { return r.json(); });
  }

  /* ================= 首页动态 ================= */
  P.feed = {
    tab: 'home',
    title: function () { return window.I18n.t("首页"); },
    render: function (ctx, host) {
      if (!window.Session.isLogin) return guestHome(ctx, host);
      var user = window.Session.user;
      host.innerHTML = '<div class="card flat" style="border:0">' + UI.skeleton(3) + '</div>';
      var login = user ? user.login : '';
      // 渲染纪元：这页两个请求都要跑一会儿，用户要是在这期间按了返回，
      // 响应落地时页面已经换了人 —— 整份丢弃，别把新页面顶掉
      // （这是全 App 的制度，见 Router.render 里 viewEpoch 的注释）。
      var epoch = window.Router.viewEpoch;
      // 登录态：只展示「我的仓库」，不出现关注动态、不出现热门仓库
      /*
        首页只发一个请求：`/user`。资料卡（头像、名字、快捷入口）和「我的仓库」
        只依赖它，一到就整页铺出来。

        以前这里还并着一条 `/search/issues` 去补「待处理议题」一节 —— 那一节
        已经移除（同一份列表在「我的议题」页里更完整、还能筛），首页因此不再
        为第二份议题数据等任何东西。
      */
      return window.API.get('/user', null, { cache: 60000 }).then(function (ru) {
        if (epoch !== window.Router.viewEpoch) return;
        var me = ru && ru.data;
        /* 首页那批仓库是用户自己从 Star 列表里挑的，存的是仓库快照，
           所以这一页一次仓库请求都不用发（见 pickRepos 上的注释）。 */
        var picks = homePicks();
        /*
         * /user 的响应体必须拿到才往下渲染 —— 这个页面每一处都在读 me.login。
         *
         * 以前不管拿到什么都没有判断：网络层把 body 弄丢时 me 是 null，
         * 先被写进 Session.user（把整站登录态一起带坏），紧接着
         * UI.avatar(me.login, ...) 抛出 "Cannot read properties of null
         * (reading 'login')"，首页只剩一句报错。
         *
         * 拿不到就用已经有的登录态顶一下；连那个也没有才报错。
         */
        if (!me || typeof me !== 'object') {
          if (user && user.login) {
            me = user;
          } else {
            host.innerHTML = UI.errorBox(new Error(window.I18n.t('用户信息读取失败')));
            return;
          }
        }
        window.Session.user = me;
        host.innerHTML =
          '<div class="page">' +
          '<div class="card">' +
          '<button class="home-shortcut" id="homeshortcut">' + shortcutInner() + '</button>' +
          quickGrid(me) +
          '</div>' +
          /*
            首页正文只有一节：**我挑出来的仓库**。

            不再抄「最近更新的仓库 / 近期动态」那套概览 —— 那些在「我的主页」里
            本来就有，首页抄一份只是让两块内容互相追着改。
            「待处理议题」也一起移除了：它和「我的议题」是同一份查询，首页只截
            前 8 条、既不能筛也不能翻，放在这里反而是个半成品入口。
          */
          '<div class="section-title">' + window.icon('checklist', 14) + ' ' + window.I18n.t("快捷列表") +
          (picks.length ? '<span class="chip" id="hpcount" style="padding:0 6px;margin-left:6px">' + picks.length + '</span>' : '') +
          '<button class="btn sm" style="margin-left:auto" id="pickrepo">' + window.icon('checklist', 13) + ' ' +
          window.I18n.t("选择") + '</button></div>' +
          (picks.length
            ? /* 仓库 / Gist 两档（与「我的 Star」同一条切换条）：一屏里几个仓库夹着
                 几个 Gist，混着滚不好找。切换只在本地筛，快照都在手里，不发请求。 */
              '<div class="tabs-pad sec">' + UI.pairTabs('hpk', [
                { key: 'repos', label: window.I18n.t('仓库') },
                { key: 'gists', label: 'Gist' }
              ], pickKind(picks)) + '</div>' +
              '<div class="list" id="hpicklist"></div>'
            : '<div class="card" style="padding:14px"><div class="muted" style="margin-bottom:10px">' +
              window.I18n.t("首页还空着：从 Star 过的仓库或 Gist 里挑几个常看的放上来") + '</div>' +
              '<button class="btn primary block" id="pickrepo2">' + window.icon('star', 14) + ' ' +
              window.I18n.t("从 Star 列表挑选") + '</button></div>') +
          '</div>';
        bindShortcut(host);
        bindPicks(host, picks);
        ['#pickrepo', '#pickrepo2'].forEach(function (sel) {
          var b = UI.$(sel, host);
          if (b) b.onclick = pickRepos;
        });
        /* 仓库卡片走全局委托（app.js 里 data-goto / data-p 那一套），
           议题行用的是自己绑的 onclick，这里都不用再逐个接 */
        bindEvents(host);
        /* 首页是原地 innerHTML 重建的（不走 Router），翻译模块拿不到
           pushState / hashchange 任何一个信号，只剩 MutationObserver 那 260ms
           兜底 —— 于是「刚进首页，仓库简介还是英文」。这一声招呼让缓存里的
           中文立刻回来，新段也马上进常规流程。 */
        touchTran(host);
      }).catch(function (e) {
        if (epoch !== window.Router.viewEpoch) return;
        host.innerHTML = UI.errorBox(e);
      });
    }
  };

  /* ================= 首页：挑仓库 / Gist ================= */
  /*
    首页显示哪几个项目由用户自己从 Star 列表里挑，存的是**快照**
    （和 repo / gist API 字段对齐），不是一个全名数组。

    理由：存名字就得每次开首页再按名字去 /user/repos 或 /user/starred 里找
    对应对象，挑的若是别人的仓库还得多跑一趟 /user/starred；存快照则一次都
    不用跑，卡片上写的时间、星数就是挑的那天的值。要刷新就再挑一次。

    Star 过的 Gist 也是「我收藏的东西」，只让挑仓库它就永远进不了首页。
    快照用 `gist:1` 标记，渲染时按标记分给 gistRow / repoRow 两种行。
  */
  var HOME_PICK_KEY = 'home_picks';

  function homePicks() {
    try {
      var arr = window.Store.getJSON(HOME_PICK_KEY, []);
      return Array.isArray(arr) ? arr.filter(function (r) {
        return r && (r.gist ? !!r.id : !!r.full_name);
      }) : [];
    } catch (e) { return []; }
  }

  /* 快捷列表当前停在哪一档（'repos' / 'gists'）。空串 = 还没选过，按「有内容
     的那一档」开 —— 只挑了 Gist 的人不该每次进首页都先看见一个空列表。
     只存内存：它是个看的位置，不是设置，不值得为它多写一个持久化键。 */
  var homeKind = '';

  function pickKindOf(r) { return r.gist ? 'gists' : 'repos'; }

  /** 这一屏该落在哪一档：记着的还在就用它，否则落在有内容的那一档 */
  function pickKind(picks) {
    var has = function (k) {
      for (var i = 0; i < picks.length; i++) if (pickKindOf(picks[i]) === k) return true;
      return false;
    };
    if (homeKind && has(homeKind)) return homeKind;
    return has('repos') ? 'repos' : 'gists';
  }

  /**
   * 快捷列表的「仓库 / Gist」切换条。
   *
   * 切档只重画这一个容器（不发请求）：首页那些项目是挑的时候存下来的快照，
   * 两档的数据本来都在手里。计数跟着当前这一档走，标题上那个小数字
   * 因此等于「下面一共几条」。
   */
  function bindPicks(host, picks) {
    var box = UI.$('#hpicklist', host);
    var tabs = UI.$('#hpk', host);
    if (!box || !tabs) return;
    var kind = pickKind(picks);
    var count = UI.$('#hpcount', host);

    function paint() {
      var list = picks.filter(function (r) { return pickKindOf(r) === kind; });
      box.innerHTML = list.length
        ? list.map(function (r) {
            /* 快照里带 gist:1 的走 gist 行（首页与「我的 Star」的 Gist 页同一套行），
               其余仍是仓库行 */
            return r.gist ? window.gistRow(r) : window.repoRow(r, '', { time: repoActivity(r) });
          }).join('')
        : '<div class="list-row static"><span class="row-main">' +
          '<span class="row-desc">' + window.I18n.t('这一档还没有挑过项目') + '</span></span></div>';
      if (count) count.textContent = list.length;
      UI.$$('button', tabs).forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-v') === kind);
      });
      /* 新画出来的行里还有英文简介，交给翻译模块（同首页其它位置） */
      touchTran(box);
    }

    UI.$$('button', tabs).forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute('data-v');
        if (!k || k === kind) return;
        kind = k;
        homeKind = k;
        paint();
      };
    });
    paint();
  }

  function snapRepo(r) {
    return {
      full_name: r.full_name, name: r.name,
      owner: r.owner ? { login: r.owner.login, avatar_url: r.owner.avatar_url } : null,
      description: r.description || '', private: !!r.private, fork: !!r.fork,
      archived: !!r.archived, html_url: r.html_url || '',
      stargazers_count: r.stargazers_count || 0, forks_count: r.forks_count || 0,
      language: r.language || null, pushed_at: r.pushed_at || null, updated_at: r.updated_at || null
    };
  }

  function snapGist(g) {
    /* files 只留文件名：gistRow 只读 key（没写描述时拿第一个当标题、筛选时当关键词），
       正文存下来既没用又把本地存储撑大 */
    var files = {};
    Object.keys(g.files || {}).forEach(function (n) { files[n] = 1; });
    return {
      gist: 1, id: g.id, description: g.description || '',
      public: !!g.public, comments: g.comments || 0,
      owner: g.owner ? { login: g.owner.login, avatar_url: g.owner.avatar_url } : null,
      files: files, updated_at: g.updated_at || null
    };
  }

  /** Star 列表（仓库 + Gist，两端都翻到底）里勾选首页要显示的项目 */
  function pickRepos() {
    if (!window.Session.isLogin) return UI.toast(window.I18n.t('请先登录'));
    var root = document.getElementById('sheet-root');
    root.innerHTML = '<div class="sheet-mask" data-close="1"></div><div class="sheet"><div class="sheet-body">' +
      '<div class="muted" style="padding:16px 4px">' + window.I18n.t("正在读取 Star 列表…") + '</div></div></div>';
    root.classList.add('show');
    var closeRaw = function () { root.classList.remove('show'); root.innerHTML = ''; };

    /* 两路一起拉，都翻到底：
       · /user/starred —— 以前只打第一页（100 条），Star 过 100 个之后，后面的
         仓库在这个面板里根本不存在，看着像「挑不到」；
       · /gists/starred —— 我 Star 的 Gist。令牌缺 gist 权限时它会 403，
         单独 catch 掉：Gist 拉不到不该把挑仓库一起带下水。 */
    Promise.all([
      window.API.paged('/user/starred', { per_page: 100, sort: 'updated' }, 10,
        { accept: 'application/vnd.github.star+json', cache: 60000 }),
      window.API.paged('/gists/starred', { per_page: 100 }, 10, { cache: 60000 })
        .catch(function () { return { data: [] }; })
    ]).then(function (both) {
      var repos = ((both[0] && both[0].data) || []).map(function (x) { return x.repo || x; })
        .filter(function (x) { return x && x.full_name; });
      var gists = ((both[1] && both[1].data) || []).filter(function (g) { return g && g.id; });
      if (!repos.length && !gists.length) {
        closeRaw();
        return UI.toast(window.I18n.t("还没有 Star 过任何仓库或 Gist"));
      }

      /* 摊平成一张表：勾选状态只用 key 记（仓库 = 全名，Gist = gist:id），
         两种对象只在画的标题和保存时那一行分叉，其余逻辑一份。 */
      var items = repos.map(function (r) { return { key: r.full_name, gist: false, obj: r }; })
        .concat(gists.map(function (g) { return { key: 'gist:' + g.id, gist: true, obj: g }; }));
      var byKey = {};
      items.forEach(function (it) { byKey[it.key] = it; });

      var chosen = {};
      homePicks().forEach(function (p) { chosen[p.gist ? 'gist:' + p.id : p.full_name] = true; });

      /* 一行一个项目：勾选方块 + 标题（仓库全名 / **Gist 描述**）+ 右侧数字
         （仓库星数 / Gist 文件数与更新时间）。勾选变了只重画这一行 —— 重画整个 body
         会把顶上筛选框里正在输的关键词一起清掉。
         Gist 的标题跟「我的 Gist」那张列表同一口径：Gist 没有名字，用户写的那句
         描述就是它的名字；没写才退回第一个文件名（见 gistRow）。 */
      function titleOf(it) {
        var o = it.obj;
        if (!it.gist) return U.esc(o.full_name);
        var first = Object.keys(o.files || {})[0] || '';
        var name = String(o.description || '').trim() || first || window.I18n.t('无描述');
        return U.esc(name) + ' <span class="chip" style="padding:0 6px">Gist</span>';
      }
      /* 右侧那一列：数字 + 图标，图标压在最右边。星数从 9 到 12 万位数不同，
         图标若排在数字左边，就会被位数顶得左右跑，一整列看着是歪的；挪到右边
         贴住行尾，图标列永远对齐，数字右端也跟着对齐（位数再多只往左长）。 */
      function sideOf(it) {
        var o = it.obj;
        if (it.gist) {
          var n = Object.keys(o.files || {}).length;
          return '<span class="opt-pk-num">' + n + ' · ' + U.timeAgo(o.updated_at) + '</span>' +
            '<span class="opt-pk-ico">' + window.icon('file-code', 12) + '</span>';
        }
        return '<span class="opt-pk-num">' + U.num(o.stargazers_count || 0) + '</span>' +
          '<span class="opt-pk-ico">' + window.icon('star', 12) + '</span>';
      }
      function optInner(it) {
        var on = !!chosen[it.key];
        var box = '<span class="opt-pk-box' + (on ? ' on' : '') + '">' +
          (on ? window.icon('check', 14) : '') + '</span>';
        return box +
          '<span class="opt-pk-title">' + titleOf(it) + '</span>' +
          '<span class="opt-pk-side muted tiny">' + sideOf(it) + '</span>';
      }
      function optHtml(it) {
        return '<button class="opt" data-key="' + U.esc(it.key) + '" data-kind="' +
          (it.gist ? 'gists' : 'repos') + '" data-q="' + U.esc(qOf(it)) + '">' +
          optInner(it) + '</button>';
      }
      /* data-q：这一行能被搜到的全部文字（仓库是全名；Gist 是描述 + 每个文件名） */
      function qOf(it) {
        var o = it.obj;
        if (!it.gist) return String(o.full_name).toLowerCase();
        return ((o.description || '') + ' ' + Object.keys(o.files || {}).join(' ')).toLowerCase();
      }

      /* 默认落在哪一档：Star 的仓库为空时直接开 Gist，不然一进来就是「没有匹配」 */
      var firstKind = repos.length ? 'repos' : 'gists';

      function bodyHtml() {
        /* Star 多的账号能拉出几百条，一屏十来个，翻起来像在扫列表 —— 顶上给个筛选框，
           输入即过滤（本地筛，不再请求）。和「我的 Star」面板同一套搜索框。
           搜索框下面再挂一条「仓库 / Gist」切换条，和平板上那一页的排版对齐：
           一屏里几百条仓库夹着几十条 Gist，混着滚动根本挑不出来。 */
        /*
          顶上这一块（搜索框 + 仓库/Gist 切换 + 一句说明）放在 .pk-head 里，
          而 .pk-head 不在滚动容器内：弹层 body 被撑成竖向 flex（.pk-body），
          只有下面那层 .pk-scroll 滚动。
          以前是用 position: sticky 钉住的，安卓 WebView 里 .sheet-body 带了
          -webkit-overflow-scrolling: touch，sticky 时常不生效 —— 输入框照样跟着
          列表跑。改成「头固定、列表单独滚」，跟滚动实现无关，必然钉住。
        */
        return '<div class="pk-head">' +
          UI.searchBox({ id: 'pkq', placeholder: window.I18n.t("筛选 Star 的仓库和 Gist…") }) +
          '<div class="pk-head-tabs">' +
          UI.pairTabs('pkk', [
            { key: 'repos', label: window.I18n.t('仓库') },
            { key: 'gists', label: 'Gist' }
          ], firstKind) + '</div>' +
          '<div class="muted pk-head-hint">' +
          window.I18n.t("勾选要放在首页的项目，可多选") + '</div>' +
          '</div>' +
          '<div class="pk-scroll">' +
          '<div id="pklist">' + items.map(optHtml).join('') + '</div>' +
          '<div class="muted small" id="pktip" style="padding:14px 4px;text-align:center" hidden>' +
          window.I18n.t("没有匹配的项目") + '</div>' +
          '</div>';
      }

      function persist() {
        var arr = items.filter(function (it) { return chosen[it.key]; })
          .map(function (it) { return it.gist ? snapGist(it.obj) : snapRepo(it.obj); });
        try { window.Store.setJSON(HOME_PICK_KEY, arr); } catch (e) { }
        return arr.length;
      }

      UI.sheet({
        title: window.I18n.t("首页显示哪些项目"),
        icon: 'repo',
        body: bodyHtml(),
        foot: '<button class="btn primary block" id="pickdone">' + window.I18n.t("完成") + '</button>',
        onMount: function (bodyEl, close) {
          /* body 变成「头 + 滚动区」两段：body 自己不滚，列表在 .pk-scroll 里滚 */
          bodyEl.classList.add('pk-body');
          var listBox = UI.$('#pklist', bodyEl);
          var tip = UI.$('#pktip', bodyEl);
          var kw = '';
          var kind = firstKind;
          /* 两个条件一起判：在不在当前这一档、命不命中关键词。
             不用 UI.filterRows —— 它只会按关键词藏行，管不了「档」。 */
          var apply = function () {
            var shown = 0;
            UI.$$('.opt[data-key]', listBox).forEach(function (el) {
              var ok = el.getAttribute('data-kind') === kind &&
                (!kw || (el.getAttribute('data-q') || '').indexOf(kw) >= 0);
              el.style.display = ok ? '' : 'none';
              if (ok) shown++;
            });
            if (tip) tip.hidden = shown > 0;
          };
          UI.$$('#pkk button', bodyEl).forEach(function (b) {
            b.onclick = function () {
              if (b.classList.contains('active')) return;
              kind = b.getAttribute('data-v');
              /* 只在面板内切，不写历史：这是同一张表的两种看法 */
              UI.$$('#pkk button', bodyEl).forEach(function (x) { x.classList.toggle('active', x === b); });
              apply();
            };
          });
          function bindRow(btn) {
            btn.onclick = function () {
              var key = btn.getAttribute('data-key');
              if (chosen[key]) delete chosen[key]; else chosen[key] = true;
              var it = byKey[key];
              if (!it) return;
              btn.outerHTML = optHtml(it);
              var next = null, kids = listBox.children;
              for (var j = 0; j < kids.length; j++) {
                if (kids[j].getAttribute('data-key') === key) { next = kids[j]; break; }
              }
              if (next) {
                bindRow(next);
                /* 新画出来的那行默认是显示的：关键词还在、或者它不是当前这一档，都得藏回去 */
                var ok = next.getAttribute('data-kind') === kind &&
                  (!kw || qOf(it).indexOf(kw) >= 0);
                next.style.display = ok ? '' : 'none';
              }
            };
          }
          UI.$$('.opt[data-key]', listBox).forEach(bindRow);
          UI.onSearch(bodyEl, 'pkq', { input: function (v) { kw = (v || '').trim().toLowerCase(); apply(); } });
          apply();
          var done = UI.$('#pickdone');
          if (done) done.onclick = function () {
            var n = persist();
            close();
            /* 就地重画首页：整页 reload 会让刚挑的顺序、滚动位置全丢 */
            window.Router.reload();
            UI.toast(n ? window.I18n.t("首页已更新") : window.I18n.t("首页项目已清空"));
          };
        },
        onClose: function () { persist(); }
      });
    }).catch(function (e) {
      closeRaw();
      UI.toast(window.I18n.t('读取 Star 列表失败：') + e.message);
    });
  }

  /* ================= 首页顶部卡片的第一格 ================= */
  /*
    这一格原来是「头像 + 名字 + @login」。它跟「我的」页那张资料卡是同一份信息，
    摆在首页占掉一整行却不干别的事，删掉头像和用户名之后这块就空出来了。
    改成一枚可自定义的快捷按钮：默认是本项目的 GitHub 地址，点一下用系统浏览器打开，
    长按改名/改链接。存 home_shortcut，清缓存不动它（app.js 的 KEEP_KEYS）。

    为什么不留头像：想认「我是谁」看「我的」页；首页要的是「一进来能顺手点去哪」。
  */
  var HOME_BTN_KEY = 'home_shortcut';
  var HOME_BTN_DEF = { label: 'GitLite', url: 'https://github.com/lhj3432/Gitlite' };

  function homeShortcut() {
    var v = window.Store.getJSON(HOME_BTN_KEY, null) || {};
    return {
      label: typeof v.label === 'string' && v.label.trim() ? v.label.trim() : HOME_BTN_DEF.label,
      url: typeof v.url === 'string' && v.url.trim() ? v.url.trim() : HOME_BTN_DEF.url
    };
  }

  /** 显示用的短地址：去掉协议与结尾斜杠，省一行宽度 */
  function shortUrl(u) {
    return String(u).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }

  function shortcutInner() {
    var hs = homeShortcut();
    return '<span class="hs-ico">' + window.icon('link-external', 16) + '</span>' +
      '<span class="hs-txt">' +
      '<span class="hs-label">' + U.esc(hs.label) + '</span>' +
      '<span class="hs-url">' + U.esc(shortUrl(hs.url)) + '</span></span>' +
      '<span class="hs-chev">' + window.icon('chevron-right', 16) + '</span>';
  }

  function repaintShortcut(host) {
    var b = UI.$('#homeshortcut', host);
    if (b) b.innerHTML = shortcutInner();
  }

  /** 点开：系统浏览器；长按（550ms）：改名与链接 */
  function bindShortcut(host) {
    var b = UI.$('#homeshortcut', host);
    if (!b) return;
    var timer = null, longPressed = false;
    var start = function () {
      longPressed = false;
      clearTimeout(timer);
      timer = setTimeout(function () { longPressed = true; editShortcut(host); }, 550);
    };
    var stop = function () { clearTimeout(timer); };
    b.addEventListener('touchstart', start, { passive: true });
    b.addEventListener('touchend', stop);
    b.addEventListener('touchcancel', stop);
    b.addEventListener('mousedown', start);
    b.addEventListener('mouseup', stop);
    b.addEventListener('mouseleave', stop);
    b.onclick = function (ev) {
      ev.preventDefault();
      if (longPressed) { longPressed = false; return; }
      openShortcut(homeShortcut());
    };
  }

  /**
   * 点开快捷按钮：按链接类型分流，别一律丢给浏览器。
   *
   *   站内可渲染（仓库 / 目录 / 文件 / gist / 议题 / 发布页…）→ 直接 Router.go。
   *     走站内路由才有登录态（Cookie 里没有令牌，浏览器打开的那些页面是**未登录**
   *     的，私有仓库直接 404 —— 这正是要分流的理由）。
   *   不可渲染的文件（Release 附件、codeload 源码包）→ 内置下载器，
   *     带 Authorization 头，私有仓库的附件也下得下来。
   *   其余（github 之外的站、App 没有的 GitHub 页面）→ 系统浏览器。
   *
   * 判断整个交给 GhLink.parse：正文里点链接走的也是它，
   * 这里再写一套正则迟早两边对不上（同一条链接在首页和正文里去向不同）。
   */
  function openShortcut(hs) {
    var hit = (window.GhLink && window.GhLink.parse) ? window.GhLink.parse(hs.url) : null;
    if (hit && hit.kind === 'route') {
      window.Router.go(hit.path);
      return;
    }
    if (hit && hit.kind === 'download' && window.Native && window.Native.downloadFile) {
      window.Native.downloadFile(hit.url, hit.name, {
        headers: window.Native.authHeaders ? window.Native.authHeaders() : null
      });
      return;
    }
    window.openWeb((hit && hit.url) || hs.url, hs.label);
  }

  function editShortcut(host) {
    var hs = homeShortcut();
    UI.sheet({
      title: window.I18n.t('修改快捷按钮'),
      body:
        '<div class="set-group-title" style="padding-left:0">' + window.I18n.t('名称') + '</div>' +
        UI.input({ id: 'hslabel', value: hs.label, placeholder: HOME_BTN_DEF.label }) +
        '<div class="set-group-title" style="padding-left:0">' + window.I18n.t('链接') + '</div>' +
        UI.input({ id: 'hsurl', value: hs.url, placeholder: HOME_BTN_DEF.url, type: 'url' }) +
        '<div class="muted tiny mt8">' + window.I18n.t('留空保存即用默认值（GitLite → 本项目仓库）') + '</div>',
      foot: '<button class="btn" id="hsreset">' + window.I18n.t('恢复默认') + '</button>' +
        '<button class="btn primary" id="hssave">' + window.I18n.t('保存') + '</button>',
      onMount: function () {
        UI.$('#hsreset').onclick = function () {
          window.Store.setJSON(HOME_BTN_KEY, HOME_BTN_DEF);
          UI.closeSheet();
          UI.toast(window.I18n.t('已恢复默认'));
          repaintShortcut(host);
        };
        UI.$('#hssave').onclick = function () {
          var label = (UI.$('#hslabel').value || '').trim();
          var url = (UI.$('#hsurl').value || '').trim();
          /* 只收 http(s)：链接会长按后被 openWeb 直接丢给浏览器，
             ftp://、javascript: 之类既打不开也没必要放开 */
          if (url && !/^https?:\/\/\S+$/i.test(url)) {
            UI.toast(window.I18n.t('链接要以 http:// 或 https:// 开头'));
            return;
          }
          window.Store.setJSON(HOME_BTN_KEY, {
            label: label || HOME_BTN_DEF.label,
            url: url || HOME_BTN_DEF.url
          });
          UI.closeSheet();
          UI.toast(window.I18n.t('已保存'));
          repaintShortcut(host);
        };
      }
    });
  }

  function quickGrid(me) {
    var items = [
      { icon: 'repo', label: window.I18n.t("我的仓库"), path: '/' + me.login + '?tab=repos' },
      { icon: 'star', label: window.I18n.t("我的 Star"), path: '/' + me.login + '?tab=stars' },
      { icon: 'issue-opened', label: window.I18n.t('我的议题'), path: '/issues/mine' },
      { icon: 'code-square', label: window.I18n.t('我的 Gist'), path: '/gists' },
      { icon: 'git-pull-request', label: window.I18n.t("我的 PR"), path: '/pulls/mine' },
      /* 第六格原是「我的组织」—— 组织列表在「我的」页的「组织」标签里本来就有，
         而通知是每天要看的东西，首页反而没有入口。换成通知，组织从「我的」页进。 */
      { icon: 'bell', label: window.I18n.t('我的通知'), path: '/notifications' }
    ];
    /* 六格快捷入口：排版和配色全交给 CSS（.qgrid）—— 原先这里是内联样式，
       字号写死 11px、颜色写死 --fg-muted、底色写死 --bg，于是在同一张卡片里
       它的字比上面那格「名字 / 地址」小一号、颜色也更淡，还不透卡片的玻璃。
       现在跟全局一致：字号走 --ui-scale、颜色取 --fg、底色透明。 */
    return '<div class="qgrid">' +
      items.map(function (it) {
        return '<button data-p="' + U.esc(it.path) + '">' +
          window.icon(it.icon, 20) + '<span>' + U.esc(it.label) + '</span></button>';
      }).join('') + '</div>';
  }

  function guestHome(ctx, host) {
    host.innerHTML =
      '<div class="page">' +
      '<div class="card" style="padding:16px">' +
      '<div class="rowflex" style="gap:12px">' + window.icon('mark-github', 34) +
      window.I18n.t('<div class="grow"><div style="font-weight:600;font-size:15px">未登录浏览模式</div>') +
      window.I18n.t('<div class="muted tiny mt8">登录后可查看动态、通知，并参与 Issue / PR 协作</div></div></div>') +
      window.I18n.t('<button class="btn primary block mt12" id="login">立即登录</button>') +
      '</div>' +
      '<div class="section-title">' + window.icon('zap', 14) + window.I18n.t(' 热门仓库</div>') +
      '<div id="pubfeed"><div class="card flat" style="border:0">' + UI.skeleton(4) + '</div></div>' +
      '</div>';
    UI.$('#login', host).onclick = function () { window.Router.go('/login?redirect=' + encodeURIComponent(location.hash.substring(1) || '/')); };
    loadHotRepos(host);
  }

  /** 未登录首页的热门仓库：star 数最高的活跃项目 */
  function loadHotRepos(host) {
    var recent = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    window.API.get('/search/repositories',
      { q: 'stars:>20000 pushed:>' + recent, sort: 'stars', order: 'desc', per_page: 15 },
      { cache: 600000 }
    ).then(function (r) {
      var box = UI.$('#pubfeed', host); if (!box) return;
      var items = (r.data && r.data.items) || [];
      box.innerHTML = items.length
        ? '<div class="list">' + items.map(function (r) { return repoRow(r); }).join('') + '</div>'
        : UI.empty('telescope', window.I18n.t("暂无数据"), window.I18n.t("请稍后重试"));
      bindEvents(box);
    }).catch(function (e) {
      var box = UI.$('#pubfeed', host);
      if (box) box.innerHTML = UI.empty({
        icon: 'alert', title: window.I18n.t('加载失败'), raw: 1,
        desc: e.rateLimited
          ? (UI.rateSpan && e.resetAt ? UI.rateSpan(e) : window.I18n.t('未登录时接口频率限制较严，登录后可正常使用。'))
          : window.I18n.t('请检查网络后重试。'),
        actions: window.I18n.t('<button class="btn mt12" id="hotretry">重试</button>')
      });
      var rb = box && UI.$('#hotretry', box);
      if (rb) rb.onclick = function () { loadHotRepos(host); };
    });
  }

  /* ---------- 事件流渲染 ---------- */

  /**
   * PushEvent 的提交数 —— 现在**经常拿不到**，不能硬拼。
   *
   * 官方 /users/{login}/events 的 PushEvent，payload 在实际响应里只剩
   * `repository_id / push_id / ref / head / before`：既没有 `size`、
   * `distinct_size`，也没有 `commits` 数组（2026-12 实测仍是如此，
   * torvalds、github、普通账号都一样）。以前这里直接拼 `p.size`，
   * 于是每一条推送都渲染成「推送了 undefined 个提交到 …」。
   *
   * 规矩：有数才写数；一点线索都没有就不写数字，退成「推送了新提交」，
   * 把分支名保住。宁可少一句话，也不在界面上留 undefined。
   */
  function pushCount(p) {
    p = p || {};
    var n = 0;
    if (typeof p.size === 'number' && isFinite(p.size) && p.size > 0) n = p.size;
    else if (typeof p.distinct_size === 'number' && isFinite(p.distinct_size) && p.distinct_size > 0) n = p.distinct_size;
    else if (p.commits && p.commits.length) n = p.commits.length;
    return n > 0 ? n : 0;
  }
  function renderEvent(e) {
    var who = e.actor && e.actor.login;
    var repo = e.repo && e.repo.name;
    var whoHtml = '<a href="#/' + U.esc(who) + '" class="who">' + U.esc(who) + '</a>';
    var repoHtml = '<a href="#/' + U.esc(repo) + '">' + U.esc(repo) + '</a>';
    var head = '', extra = '', iconName = 'dot-fill';
    var p = e.payload || {};

    switch (e.type) {
      case 'PushEvent':
        iconName = 'git-commit';
        var branch = (p.ref || '').replace('refs/heads/', '');
        /* 有提交数就照写，没有就说「推送了新提交」（见 pushCount 注释） */
        var cnt = pushCount(p);
        /* 空格自己给：英文词条里再带前导空格会拼出双空格（上游那条
           ' 推送了 ' 的英文是 ' pushed to '，配上数字会读成
           "pushed to 3 commits to" —— 顺手换成 '推送了 ' + ' 个提交到 '）。 */
        head = whoHtml + ' ' + (cnt
            ? window.I18n.t('推送了 ') + cnt + window.I18n.t(' 个提交到 ')
            : window.I18n.t('推送了新提交到 ')) +
          repoHtml + window.I18n.t(' 的 <span class="mono">') + U.esc(branch) + '</span>';
        extra = (p.commits || []).slice(0, 4).map(function (c) {
          return '<div class="event-commit">' + U.esc((c.sha || '').substring(0, 7)) + ' ' + U.esc((c.message || '').split('\n')[0]) + '</div>';
        }).join('');
        if (extra) extra = '<div class="event-commits">' + extra + '</div>';
        break;
      case 'WatchEvent': iconName = 'star'; head = whoHtml + window.I18n.t(" star 了 ") + repoHtml; break;
      case 'ForkEvent': iconName = 'repo-forked';
        head = whoHtml + window.I18n.t(" fork 了 ") + repoHtml + (p.forkee ? window.I18n.t(' 到 <a href="#/') + U.esc(p.forkee.full_name) + '">' + U.esc(p.forkee.full_name) + '</a>' : ''); break;
      case 'CreateEvent': iconName = p.ref_type === 'repository' ? 'repo' : 'git-branch';
        head = whoHtml + window.I18n.t(" 创建了 ") + (p.ref_type === 'repository' ? window.I18n.t('仓库') : (p.ref_type === 'tag' ? window.I18n.t('标签') : window.I18n.t('分支'))) +
          ' ' + (p.ref_type === 'repository' ? repoHtml : '<span class="mono">' + U.esc(p.ref || '') + '</span>' + window.I18n.t(' 于 ') + repoHtml); break;
      case 'DeleteEvent': iconName = 'trash'; head = whoHtml + window.I18n.t(" 删除了 ") + U.esc(p.ref_type || '') + ' <span class="mono">' + U.esc(p.ref || '') + window.I18n.t('</span> 于 ') + repoHtml; break;
      case 'IssuesEvent': iconName = 'issue-opened';
        head = whoHtml + ' ' + (p.action === 'closed' ? window.I18n.t('关闭') : p.action === 'reopened' ? window.I18n.t('重新打开') : window.I18n.t('创建')) + window.I18n.t(" 议题 ") +
          '<a href="#/' + U.esc(repo) + '/issues/' + (p.issue && p.issue.number) + '">#' + (p.issue && p.issue.number) + window.I18n.t('</a> 于 ') + repoHtml;
        if (p.issue) extra = '<div class="muted tr-body" style="margin-top:4px">' + U.esc(U.excerpt ? window.MD.excerpt(p.issue.title, 90) : p.issue.title) + '</div>';
        break;
      case 'IssueCommentEvent': iconName = 'comment';
        head = whoHtml + window.I18n.t(" 评论了议题 ") + '<a href="#/' + U.esc(repo) + '/issues/' + (p.issue && p.issue.number) + '">#' + (p.issue && p.issue.number) + window.I18n.t('</a> 于 ') + repoHtml;
        if (p.comment) extra = '<div class="muted tr-body" style="margin-top:4px">' + U.esc(window.MD.excerpt(p.comment.body, 110)) + '</div>';
        break;
      case 'PullRequestEvent': iconName = p.payload ? 'git-pull-request' : 'git-pull-request';
        var pr = p.pull_request || {};
        iconName = pr.merged ? 'git-merge' : p.action === 'closed' ? 'git-pull-request' : 'git-pull-request';
        head = whoHtml + ' ' + (p.action === 'closed' ? (pr.merged ? window.I18n.t('合并') : window.I18n.t('关闭')) : p.action === 'opened' ? window.I18n.t('创建') : window.I18n.t("更新")) + ' PR ' +
          '<a href="#/' + U.esc(repo) + '/pull/' + pr.number + '">#' + pr.number + window.I18n.t('</a> 于 ') + repoHtml;
        if (pr.title) extra = '<div class="muted" style="margin-top:4px">' + U.esc(window.MD.excerpt(pr.title, 90)) + '</div>';
        break;
      case 'PullRequestReviewEvent': iconName = 'check'; head = whoHtml + window.I18n.t(' 评审了 PR <a href="#/') + U.esc(repo) + '/pull/' + (p.pull_request && p.pull_request.number) + '">#' + (p.pull_request && p.pull_request.number) + window.I18n.t('</a> 于 ') + repoHtml; break;
      case 'PullRequestReviewCommentEvent': iconName = 'comment'; head = whoHtml + window.I18n.t(" 评论了 PR 代码 于 ") + repoHtml; break;
      case 'ReleaseEvent': iconName = 'tag'; head = whoHtml + window.I18n.t(" 发布了 ") + U.esc((p.release && p.release.tag_name) || window.I18n.t("新版本")) + window.I18n.t(' 于 ') + repoHtml; break;
      case 'FollowEvent': iconName = 'person'; head = whoHtml + window.I18n.t(' 关注了 <a href="#/') + U.esc(p.target && p.target.login) + '">' + U.esc(p.target && p.target.login) + '</a>'; break;
      case 'MemberEvent': iconName = 'people';
        /* 这句是「A 把 B 加为某仓库的协作者」，中英词序完全不同，
           拼碎片拼不出一句通顺的英文，改走整句模板。 */
        var mLogin = U.esc(p.member && p.member.login);
        head = whoHtml + window.tf('将 {m} 添加为 {repo} 的协作者', {
          m: '<a href="#/' + mLogin + '">' + mLogin + '</a>',
          repo: repoHtml
        }); break;
      case 'ForkEvent2': break;
      case 'GollumEvent': iconName = 'book'; head = whoHtml + window.I18n.t(" 编辑了 ") + repoHtml + window.I18n.t(" 的 Wiki"); break;
      case 'PublicEvent': iconName = 'globe'; head = whoHtml + window.I18n.t(" 将 ") + repoHtml + window.I18n.t(" 设为公开"); break;
      case 'CommitCommentEvent': iconName = 'comment'; head = whoHtml + window.I18n.t(" 评论了提交 于 ") + repoHtml; break;
      case 'SponsorshipEvent': iconName = 'heart'; head = whoHtml + window.I18n.t(" 发起了赞助"); break;
      case 'OrgBlockEvent': iconName = 'blocked'; head = whoHtml + window.I18n.t(" 更新了组织屏蔽设置"); break;
      default:
        iconName = 'dot-fill';
        head = whoHtml + ' · ' + U.esc(String(e.type).replace(/Event$/, '')) + window.I18n.t(' 于 ') + repoHtml;
    }
    return '<div class="event"><div class="event-ico">' + window.icon(iconName, 16) + '</div>' +
      '<div class="event-body"><div>' + head + '</div>' + extra +
      '<div class="when">' + U.timeAgo(e.created_at) + '</div></div></div>';
  }

  function bindEvents(root) {
    UI.$$('a[href^="#/"]', root).forEach(function (a) {
      a.onclick = function (ev) { ev.preventDefault(); window.Router.go(a.getAttribute('href').substring(1)); };
    });
    // data-p / data-go 由 app.js 的全局委托统一处理，无需逐元素绑定
  }
  P.feed.bindEvents = bindEvents;
  window.renderEvent = renderEvent;
  window.bindHashLinks = bindEvents;

  /* ================= 通知 ================= */
  /* 长按进入多选：勾选的 id 存在这里，翻页/刷新会重置 */
  var notifSel = { on: false, ids: {} };

  /**
   * 本机「已清除（Done）」清单 —— 修「点击删除之后刷新又出现」的根。
   *
   * 病根不在删除动作（DELETE threads 标 Done 在服务端是成功的，204），
   * 而在 GitHub REST API 的结构性缺陷：标了 Done 的线程，GET /notifications
   * ?all=true 照样原样返回，返回体里也没有任何字段标记它已 Done（连
   * 2026-03-10 新版 API 都没加）。官方网页版用的是带 is:done 过滤的私有
   * beta 接口，第三方用不了 —— 社区（gh-notify #47）多人实测证实。
   *
   * 我们「已读 / 全部」tab 是客户端过滤 !unread 的：Done 线程 unread=false，
   * 刷新后自然又被画回来 —— 「删了刷新又出现」就是这么来的。
   *
   * REST 层面无解，只能本机记账：标 Done 成功的 id 记进这份清单，
   * 渲染时挡在收件箱外。未读的一律放行 —— Done 后有新活动的线程会被
   * GitHub 复活成未读，那是真新消息，必须看得见。
   * 清单按登录账号隔离，FIFO 上限 500 条，只进不出（复活的也留着，
   * 反正 unread=true 时不过滤它）。
   */
  var NOTIF_DONE_PREFIX = 'notif_done_v1_';
  var NOTIF_DONE_MAX = 500;
  function notifDoneKey() {
    return NOTIF_DONE_PREFIX + ((window.Session.user && window.Session.user.login) || '_');
  }
  function notifDoneSet() {
    var arr = [];
    try { arr = window.Store.getJSON(notifDoneKey(), []) || []; } catch (e) {
     arr = []; }
    var set = {};
    if (Object.prototype.toString.call(arr) === '[object Array]') {
      arr.forEach(function (id) { set[String(id)] = true; });
    }
    return set;
  }
  function notifMarkDones(ids) {
    if (!ids || !ids.length) return;
    try {
      var arr = window.Store.getJSON(notifDoneKey(), []) || [];
      if (Object.prototype.toString.call(arr) !== '[object Array]') arr = [];
      ids.forEach(function (id) {
        id = String(id);
        if (arr.indexOf(id) < 0) arr.push(id);
      });
      if (arr.length > NOTIF_DONE_MAX) arr = arr.slice(arr.length - NOTIF_DONE_MAX);
      window.Store.setJSON(notifDoneKey(), arr);
    } catch (e) {
    }
  }

  function notifSelCount() {
    return Object.keys(notifSel.ids).filter(function (k) { return notifSel.ids[k]; }).length;
  }

  /** 长按 500ms 触发；手指滑动超过 8px 当作滚动，不触发 */
  function bindLongPress(el, fn) {
    var t = null, sx = 0, sy = 0, moved = false;
    function start(x, y) {
      moved = false; sx = x; sy = y;
      clearTimeout(t);
      t = setTimeout(function () { if (!moved) fn(); }, 500);
    }
    function move(x, y) {
      if (Math.abs(x - sx) > 8 || Math.abs(y - sy) > 8) { moved = true; clearTimeout(t); }
    }
    function end() { clearTimeout(t); }
    function pt(e) { var p = e.touches && e.touches[0]; return p ? [p.clientX, p.clientY] : [e.clientX, e.clientY]; }
    el.addEventListener('touchstart', function (e) { var p = pt(e); start(p[0], p[1]); }, { passive: true });
    el.addEventListener('touchmove', function (e) { var p = pt(e); move(p[0], p[1]); }, { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    el.addEventListener('mousedown', function (e) { var p = pt(e); start(p[0], p[1]); });
    el.addEventListener('mousemove', function (e) { var p = pt(e); move(p[0], p[1]); });
    el.addEventListener('mouseup', end);
    el.addEventListener('mouseleave', end);
  }

  /**
   * 通知条目按 GitHub 的 subject.type 决定图标和那行小字。
   *
   * 以前只认四种（议题 / PR / 发布 / 提交），其余一律画成议题图标、
   * 第二行直接把英文原样 `CheckSuite` 打在界面上 —— Actions 跑失败
   * 推过来的通知就长这样，点开还只会弹「暂不支持打开该类型」。
   * 现在按官方的九种类型各给一个图标和中文名，认不出的才退回铃铛 + 只写仓库。
   */
  var NOTIF_TYPES = {
    Issue: { icon: 'issue-opened', label: window.I18n.t('议题') },
    PullRequest: { icon: 'git-pull-request', label: window.I18n.t('拉取请求') },
    Discussion: { icon: 'comment-discussion', label: window.I18n.t('讨论') },
    Commit: { icon: 'git-commit', label: window.I18n.t('提交') },
    Release: { icon: 'tag', label: window.I18n.t('发布') },
    CheckSuite: { icon: 'workflow', label: 'Actions' },
    WorkflowRun: { icon: 'workflow', label: 'Actions' },
    RepositoryVulnerabilityAlert: { icon: 'shield', label: window.I18n.t('安全告警') },
    RepositoryInvitation: { icon: 'mail', label: window.I18n.t('邀请') }
  };

  function notifTypeMeta(type) {
    return NOTIF_TYPES[type] || { icon: 'bell', label: '' };
  }

  P.notifications = {
    /* 不再是底栏标签：从「我的 → 查看合集 → 通知」进来的一层内页。
       不挂 tab 字段，底栏就不点亮任何一格（和我的 Gist / 我的议题一致）。 */
    title: function () { return window.I18n.t("通知"); },
    menu: function () {
      return [
        { icon: 'check', label: window.I18n.t('全部标为已读'), key: 'readall' },
        { icon: 'trash', label: window.I18n.t("清空已读"), key: 'clearread' },
        { icon: 'tasklist', label: window.I18n.t("批量选择"), key: 'multi' },
        { icon: 'sync', label: window.I18n.t('刷新'), key: 'refresh' },
        { icon: 'eye', label: window.I18n.t("只看未读"), key: 'unread' },
        /* 改完就地生效：人在通知页，正嫌「怎么还不来」，这时候最想调的就是它，
           不必先退回「设置」再翻回来。面板就一份（App.notifPollSheet）。 */
        { icon: 'clock', label: window.I18n.t('检测通知周期'), key: 'interval' }
      ];
    },
    onMenu: function (key) {
      // 与首页菜单同理：刷新 = 清缓存 + 重画，保证拿到的是最新数据
      if (key === 'refresh') { window.API.clearCache(); return window.Router.reload(); }
      if (key === 'unread') return window.Router.go('/notifications?all=0');
      if (key === 'interval') return window.App.notifPollSheet();
      if (key === 'multi') {
        notifSel = { on: true, ids: {} };
        window.Router.reload();
        return UI.toast(window.I18n.t("已进入多选，点条目可勾选"));
      }
      if (key === 'readall') {
        UI.confirm(window.I18n.t('全部标为已读'), window.I18n.t("将把所有通知标记为已读，确定继续？"), window.I18n.t('标记')).then(function (ok) {
          if (!ok) return;
          window.API.put('/notifications', {}).then(function () {
            UI.toast(window.I18n.t("已全部标为已读"));
            /* 底栏的未读角标随「通知」这一格一起删了，这里只管把列表按新状态重画 */
            window.Router.reload();
          }).catch(function (e) { UI.toast(window.I18n.t('操作失败：') + e.message); });
        });
      }
      /**
       * 清空已读：把所有「已读」通知批量标记为 Done（成功 204）。
       *
       * 已读 tab 以前没有一键清理入口 —— 只能长按进多选再删，藏得深。
       * 未读通知不受任何影响；接口同 removeSelected（DELETE threads）。
       * 成功的 id 一律 notifMarkDones 记账 —— REST 的 all=true 会把 Done
       * 线程照样拉回来，不记账的话「清空」后一刷新全部复活。
       */
      if (key === 'clearread') {
        UI.confirm(window.I18n.t("清空已读通知"),
          window.I18n.t('将把所有「已读」通知标记为「已完成」（Done），从收件箱彻底消失（和网页版点 Done 效果相同）。未读通知不受影响。'),
          window.I18n.t('清空'), true).then(function (ok) {
          if (!ok) return;
          UI.loading(true);
          /*
            进通知页 = 用户主动来看消息。顺手让原生侧也立刻查一遍 ——
            这样后台提醒有没有在工作，当场就能验证（有新通知会直接弹到
            系统通知栏），不用干等一个周期（默认 5 分钟）才知道。

            注意这不是开关，只是把下一轮检查提前；失败也无所谓，
            页面本身的数据照常从前端接口来。
          */
          try { if (window.NativeBridge && window.NativeBridge.checkNotificationsNow) window.NativeBridge.checkNotificationsNow(); } catch (e) {
    }

          window.API.paged('/notifications', { all: 'true', per_page: 100 }, 5).then(function (r) {
            var reads = (r.data || []).filter(function (n) { return !n.unread; });
            if (!reads.length) { UI.loading(false); UI.toast(window.I18n.t('没有已读通知')); return; }
            return Promise.all(reads.map(function (n) {
              return window.API.del('/notifications/threads/' + n.id).then(function () { return String(n.id); })
                .catch(function (e) { return (e && (e.status === 404 || e.notFound)) ? String(n.id) : null; });
            })).then(function (rs) {
              UI.loading(false);
              var failed = rs.filter(function (x) { return !x; }).length;
              notifMarkDones(rs.filter(function (x) { return !!x; }));   // 记账：刷新后别再回来
              window.Router.reload();
              UI.toast(failed
                ? window.tf('已清除 {ok} 条，{bad} 条失败', { ok: reads.length - failed, bad: failed })
                : (window.I18n.t('已清除 ') + reads.length + window.I18n.t(' 条已读通知')));
            });
          }).catch(function (e) { UI.loading(false); UI.toast(window.I18n.t('操作失败：') + e.message); });
        });
      }
    },
    render: function (ctx, host) {
      var mode = ctx.query.read === '1' ? 'read' : (ctx.query.all === '1' ? 'all' : 'unread');
      host.innerHTML = '<div class="seg-wrap" style="padding:10px 12px">' +
        UI.seg('nseg', [{ key: 'unread', label: window.I18n.t("未读") }, { key: 'read', label: window.I18n.t("已读") }, { key: 'all', label: window.I18n.t('全部') }], mode) +
        '</div><div id="nlist">' + UI.skeleton(4) + '</div>';
      UI.$$('#nseg button', host).forEach(function (b) {
        b.onclick = function () {
          var v = b.getAttribute('data-v');
          /* replace 而不是 go：未读 / 已读 / 全部 是同一页的三种看法，
             写历史的话按返回会「倒着把看过的档再走一遍」，走完才退得出去。
             这和「我的议题」三个 tab 的处理保持一致。 */
          window.Router.replace('/notifications' + (v === 'all' ? '?all=1' : v === 'read' ? '?read=1' : ''));
        };
      });
      // 已读 / 全部都需要向服务端要全量数据，再由前端筛选；只看未读则用默认接口
      var params = { per_page: 50 };
      if (mode !== 'unread') params.all = 'true';

      /*
        流式上屏：一页 50 条，最多 4 页（200 条）。

        以前这里是**一次请求 + 等齐再画**，两个毛病：
          1) 只有一页 50 条，通知多的人永远看不到第 51 条起的东西，
             还没有任何「还有更多」的提示；
          2) 请求没回来的这段时间整块是骨架屏，网慢的时候什么也读不到。
        现在每回来一页就往下接一段，底部挂一行「正在读取…」，
        最后一页到了再把这行摘掉 —— 与探索页活动流是同一套做法。
      */
      var box = UI.$('#nlist', host);
      if (!box) return;

      var seenIds = {};      // 去重：翻页时若服务端有新消息插进来，同一 id 不重复画
      var painted = false;   // 第一屏是否已经画出来（决定用列表还是空态）

      function rowHtml(n) {
        var type = (n.subject && n.subject.type) || '';
        var meta = notifTypeMeta(type);
        return '<button class="notif' + (n.unread ? ' unread' : '') + '" data-id="' + U.esc(n.id) + '" data-url="' + U.esc(n.subject && n.subject.url || '') +
          '" data-type="' + U.esc(type) +
          '" data-repo="' + U.esc(n.repository && n.repository.full_name || '') +
          '" data-updated="' + U.esc(n.updated_at || '') +
          '" data-latest="' + U.esc(n.subject && n.subject.latest_comment_url || '') + '">' +
          '<span class="notif-pick" aria-hidden="true"></span>' +
          '<span class="notif-ico">' + window.icon(meta.icon, 18) + '</span>' +
          '<span class="row-main"><span class="notif-title">' + U.esc(n.subject && n.subject.title || window.I18n.t('(无标题)')) + '</span>' +
          '<span class="notif-desc">' + U.esc(n.repository && n.repository.full_name || '') +
          (meta.label ? ' · ' + U.esc(window.I18n.t(meta.label)) : '') + '</span>' +
          '<span class="notif-desc">' + U.timeAgo(n.updated_at) + '</span></span></button>';
      }

      function paint(all, done) {
        /* Done 线程在 all=true 里照样回来（REST 不过滤、无字段可区分），
           用本机「已清除」清单挡掉；未读（含 Done 后复活的）一律放行。 */
        var dones = notifDoneSet();
        var incoming = (all || []).filter(function (n) {
          if (!n || seenIds[String(n.id)]) return false;
          if (!n.unread && dones[String(n.id)]) return false;
          if (mode === 'read') return !n.unread;
          if (mode === 'unread') return n.unread;
          return true;
        });
        incoming.forEach(function (n) { seenIds[String(n.id)] = 1; });

        /* 「仅发布」这一档已移除（见 page-repo.js 的 watchModeFrom 注释），
           通知列表不再按仓库做前端过滤：服务端给什么就显示什么，
           少消息和多消息的锅都不背。 */
        if (!painted) {
          if (!incoming.length) {
            if (!done) return;   // 这一页全被过滤掉了，等下一页
            /* 「未读」这一档空了 = 真的没有未读了：顶栏铃铛和红点必须跟着灭，
               否则页面上写着「没有通知」，右上角还挂着个红点。 */
            if (mode === 'unread') window.App.setUnread(0);
            box.innerHTML = (mode === 'read'
              ? UI.empty('check', window.I18n.t('没有已读通知'), window.I18n.t("读过的通知会归档到这里"))
              : UI.empty('bell', window.I18n.t("没有通知"), window.I18n.t("有新消息时会显示在这里")));
            painted = true;
            return;
          }
          box.innerHTML = '<div class="list" id="nrows"></div>' +
            '<div class="stream-foot" id="nfoot">' + window.I18n.t('正在读取…') + '</div>' +
            '<div class="sel-bar" id="nselbar" hidden>' +
            window.I18n.t('<button class="sel-btn" data-act="all" id="nselall">全选</button>') +
            window.I18n.t('<span class="sel-count" id="nselcount">已选 0 条</span>') +
            '<button class="sel-btn danger" data-act="del">' + window.icon('trash', 15) + window.I18n.t(' 删除</button>') +
            window.I18n.t('<button class="sel-btn" data-act="exit">完成</button>') +
            '</div>';
          painted = true;
          /* 选择栏只存在一次，绑定也就只做一次 */
          UI.$$('#nselbar .sel-btn', box).forEach(function (b) {
            b.onclick = function () {
              var act = b.getAttribute('data-act');
              if (act === 'all') {
                var rows = UI.$$('.notif', box);
                var allOn = rows.length > 0 && notifSelCount() === rows.length;
                if (allOn) {
                  notifSel.ids = {};
                } else {
                  rows.forEach(function (n) { notifSel.ids[n.getAttribute('data-id')] = true; });
                }
              } else if (act === 'exit') {
                notifSel = { on: false, ids: {} };
              } else if (act === 'del') {
                removeSelected();
              }
              sync();
            };
          });
        }

        var rows = UI.$('#nrows', box);
        if (rows && incoming.length) rows.insertAdjacentHTML('beforeend', incoming.map(rowHtml).join(''));

        /* 只给新节点挂事件：已经绑过的行带 data-bound 标记，跳过 */
        UI.$$('.notif', box).forEach(function (btn) {
          if (!btn.getAttribute('data-bound')) bindRow(btn);
        });

        var foot = UI.$('#nfoot', box);
        if (foot && done) foot.remove();

        // 通知标题是英文原文，这一句让译过的一先还原、新的跟着补翻
        if (incoming.length) touchTran(box);
        sync();
      }

      return window.API.paged('/notifications', params, 4, null, function (all, done) {
        if (!document.body.contains(box)) return;   // 页面已经被换掉，整份丢弃
        paint(all, done);
      }).catch(function (e) {
        /* 已经画出来的内容不要被一条错误信息顶掉；只有一片空白时才报错 */
        if (!painted) { box.innerHTML = UI.errorBox(e); return; }
        UI.toast(window.I18n.t('读取通知失败：') + e.message);
      }).then(function () {
        /* 列表读完后跟服务端对一次数字：本机加减只保证「这一趟」准，
           网页端 / 别的设备读过的这边并不知道，进这一页就以服务端为准修正顶栏。 */
        if (document.body.contains(box)) window.App.refreshUnread();
      });

      function bindRow(btn) {
        btn.setAttribute('data-bound', '1');
        var id = btn.getAttribute('data-id');
        var suppress = false;   // 长按抬起时会补一次 click，要挡掉
        bindLongPress(btn, function () {
          suppress = true;
          UI.haptic();
          notifSel.on = true;
          notifSel.ids[id] = !notifSel.ids[id];
          sync();
        });
        btn.onclick = function () {
          if (suppress) { suppress = false; return; }
          if (notifSel.on) { notifSel.ids[id] = !notifSel.ids[id]; sync(); return; }
          openNotification({
            url: btn.getAttribute('data-url'),
            id: id,
            type: btn.getAttribute('data-type') || '',
            repo: btn.getAttribute('data-repo') || '',
            updated: btn.getAttribute('data-updated') || '',
            onRead: function () {
              var row = box.querySelector('.notif[data-id="' + id + '"]');
              /* 原本是未读的才减一：在「已读 / 全部」档点开一条早就读过的，
                 再减就成了负数（setUnread 会夹到 0，但别让计数先错） */
              if (row && row.classList.contains('unread')) window.App.unreadDelta(-1);
              if (row) row.classList.remove('unread');
              /* 「未读」这一档本来就只放未读的：读掉的那条直接从当前列表移除，
                 否则读完了还挂在未读里，看着像没生效。 */
              var tab = (location.hash.match(/[?&]read=1/) ? 'read' : (location.hash.match(/[?&]all=1/) ? 'all' : 'unread'));
              if (tab === 'unread' && row && row.parentNode) {
                row.parentNode.removeChild(row);
                if (!box.querySelector('.notif')) paint([], true);
              }
            }
          });
        };
      }


        /** 勾选状态同步到界面：显示/隐藏操作栏、打勾、更新计数 */
        function sync() {
          var bar = UI.$('#nselbar', box);
          if (bar) bar.hidden = !notifSel.on;
          var c = UI.$('#nselcount', box);
          if (c) c.textContent = window.I18n.t("已选 ") + notifSelCount() + window.I18n.t(' 条');
          var rows = UI.$$('.notif', box);
          rows.forEach(function (b) {
            b.classList.toggle('picking', notifSel.on);
            b.classList.toggle('sel', !!notifSel.ids[b.getAttribute('data-id')]);
          });
          // 全选按钮在「全选 / 取消」之间切换
          var ab = UI.$('#nselall', box);
          if (ab) {
            var all = rows.length > 0 && notifSelCount() === rows.length;
            ab.textContent = all ? window.I18n.t("取消全选") : window.I18n.t("全选");
          }
          // 底部操作栏浮在内容上，给列表留出空间
          box.style.paddingBottom = notifSel.on ? '56px' : '';
          /*
            多选态把返回键先吃掉：长按选了几条再按返回，想的是「退出选择」，
            不是「离开通知页」。钩子在 Router.render 里会随换页清空，
            所以离开这一页之后不会有人拦着返回键。
          */
          window.App.onPageBack = notifSel.on ? function () {
            notifSel = { on: false, ids: {} };
            sync();
            return true;
          } : null;
        }

        /**
         * 彻底删除选中的通知。
         *
         * 动作本身：DELETE /notifications/threads/{id} = 「标记为 Done」（成功 204），
         * 和网页版收件箱点 Done 是同一个动作。
         *
         * 「删了刷新又出现」的调查结论（这层窗户纸捅了三次才捅对）：
         * 1) 最早用 PATCH —— 不是 Done 端点的方法，404 被吞，假删除；
         * 2) 换成 DELETE 后曾以为「成功返回 205 被误判空 body 故障」是根 ——
         *    方向又偏了：Done 成功返回的是 204，本来就在白名单里。
         *    （205 白名单没白加：单条标已读的正确方法 PATCH 就返回 205。）
         * 3) 真正的根：GitHub REST 的结构性缺陷 —— 标 Done 成功后，
         *    GET /notifications?all=true 照样把 Done 线程拉回来，返回体里
         *    没有任何字段标记它已 Done（2026-03-10 新版 API 也没加；
         *    官方网页版用的是带 is:done 的私有 beta 接口，第三方用不了）。
         *    「已读 / 全部」tab 按 !unread 过滤，Done 线程自然又画回来。
         *    → 解法：notifMarkDones 本机记账，渲染时挡掉（见上方注释）。
         *
         * 另：DELETE 一条已 Done / 已不存在的通知会回 404，按成功算。
         * 只有真正成功的条目才从界面移除并记账；失败的留在列表里。
         */
        function removeSelected() {
          var ids = Object.keys(notifSel.ids).filter(function (k) { return notifSel.ids[k]; });
          if (!ids.length) return UI.toast(window.I18n.t("还没有勾选通知"));
          UI.confirm(window.tf('删除 {n} 条通知', { n: ids.length }),
            window.I18n.t('会把这些通知标记为「已完成」（Done）—— 从通知收件箱里彻底消失，') +
            window.I18n.t('下次打开不会再出现（和网页版点 Done 效果相同）。'),
            window.I18n.t('删除'), true).then(function (ok) {
            if (!ok) return;
            UI.loading(true);
            Promise.all(ids.map(function (id) {
              return window.API.del('/notifications/threads/' + id).then(function () { return id; })
                .catch(function (e) { return (e && (e.status === 404 || e.notFound)) ? id : null; });
            })).then(function (rs) {
              UI.loading(false);
              var failed = 0, okIds = [], unreadGone = 0;
              ids.forEach(function (id, i) {
                if (rs[i]) {
                  okIds.push(id);
                  var el = UI.$('.notif[data-id="' + id + '"]', box);
                  /* 「删掉的里面有几条还没读」要在移除节点前数：Done 之后
                     REST 不再返回它们，服务端数字会自己变小，但顶栏要立刻跟上 */
                  if (el && el.classList.contains('unread')) unreadGone++;
                  if (el) el.remove();
                } else {
                  failed++;
                  notifSel.ids[id] = false;   // 失败的留下，不再勾着
                }
              });
              notifMarkDones(okIds);   // 记账：刷新后别再被 all=true 拉回来
              if (unreadGone) window.App.unreadDelta(-unreadGone);
              var left = UI.$('.notif', box);
              if (!left) {
                notifSel = { on: false, ids: {} };
                box.innerHTML = UI.empty('check', window.I18n.t("通知都处理完了"), window.I18n.t("有新的消息会再出现在这里"));
              } else {
                sync();
              }
              UI.toast(failed ? window.tf('已移除 {ok} 条，{bad} 条失败', { ok: ids.length - failed, bad: failed })
                : window.tf('已移除 {n} 条通知', { n: ids.length }));
            });
          });
        }

    }
  };

  /** 从 API 地址里抠出 owner/repo（通知的 subject.url 一律是 api.github.com/repos/…） */
  function repoOfApiUrl(u) {
    var m = String(u || '').match(/\/repos\/([^/]+\/[^/]+)/);
    return m ? m[1] : '';
  }

  /**
   * 标一条通知为已读，并在成功后回调（界面就地改那一行）。
   *
   * 文档方法是 PATCH（成功 205，已在 api.js 白名单里）—— 以前用 PUT 是错的：
   * PUT 不是这个端点的方法，404 被静默吞掉，「打开之后还是未读」。
   * 整箱标已读才是 PUT /notifications，别搞混。
   */
  function markReadThread(id, onRead) {
    if (!id) return;
    window.API.patch('/notifications/threads/' + id, {}).catch(function () {}).then(function () {
      if (typeof onRead === 'function') onRead();
    });
  }

  /**
   * 打开一条通知。
   *
   * 分流顺序（原则：能在站内渲染的一律站内打开，带登录态）：
   *   ① 议题 / PR / 讨论 → 站内议题页（讨论没有站内页面，走系统浏览器）
   *   ② Actions（CheckSuite / WorkflowRun）→ 先找对应的工作流运行，
   *      找得到就进运行页；找不到退到那次提交
   *   ③ 发布 → 站内发布页（?tag=，标签名带斜杠也不会被拆开）
   *   ④ 提交 → 站内提交页
   *   ⑤ 其余类型 → 有 html_url 就交给 GhLink.parse 统一分流（站内 / 下载 / 系统浏览器）
   *
   * 以前只有 ①③ 里的一小截 + ④，其他一律「暂不支持打开该类型」——
   * Actions 通知因此是点不动的死行。
   */
  function openNotification(o) {
    o = o || {};
    var url = o.url || '', id = o.id, type = o.type || '', onRead = o.onRead;
    var full = repoOfApiUrl(url) || o.repo || '';

    /* 有些通知天生没有详情地址：CheckSuite 的 subject.url 在官方接口里**就是 null**
       （2026-12-30 实测仓库里两条 ci_activity 通知 url / latest_comment_url 均为 null，
       只给了标题「Build APK workflow run failed for main branch」）。
       以前这里一句 `if (!url) return;` 把点击整个吞掉 —— 既没跳转也没提示，
       连已读都没标，那一行就一直挂在「未读」里，看起来就是「点了没反应」。 */
    if (!url) {
      markReadThread(id, onRead);
      if (isActionsType(type) && full) {
        if (!openNewestRunIfFresh(full, o.updated)) {
          UI.toast(window.I18n.t('这条通知没有详情地址，已打开 Actions 列表'));
          window.Router.go('/' + full + '/actions');
        }
        return;
      }
      UI.toast(window.I18n.t('这条通知没有可打开的详情'));
      return;
    }

    /* 标已读 + 就地改那一行，实现见 markReadThread（打开任何一条都走它） */
    var markRead = function () { markReadThread(id, onRead); };
    UI.loading(true);
    window.API.get(url.replace('https://api.github.com', '')).then(function (r) {
      UI.loading(false);
      markRead();
      /* 拿回来的是「线程」（thread），真正的对象在 thread.subject.url 里。
         以前直接把 thread 交给 openSubject —— 线程没有 html_url，
         三个正则全不命中，最后落到「暂不支持打开该类型」，看起来就是点了没反应。 */
      var d = r.data || {};
      if (openThreadSubject(d.subject || {}, type, (d.repository && d.repository.full_name) || full)) return;
      openSubject(type, d, url, full);
    }).catch(function (e) {
      UI.loading(false);
      markRead();
      /* 取不到详情不等于点不动：Actions 进仓库的 Actions 页；
         其余类型推得出网页地址就交给系统浏览器（讨论、安全告警这类站内本来没页面）。 */
      if (isActionsType(type) && full) {
        UI.toast(window.I18n.t('读取运行详情失败，已打开 Actions 列表'));
        window.Router.go('/' + full + '/actions');
        return;
      }
      var w = webUrlOfSubject(url, full, type);
      if (w) { window.openWeb(w); return; }
      UI.toast(window.I18n.t("打开失败：") + e.message);
    });
  }

  /**
   * CheckSuite 通知没有运行 id，只能「猜」一次：刚跑完的通知，最新那次运行就是它。
   *
   * 用通知的 updated_at 卡一个 10 分钟窗口 —— 超出窗口就不再猜（几天后才点开，
   * 最新运行早就换了别的），直接给 Actions 列表更诚实。
   * 猜是按「最新一次」取的，多花一个请求（per_page=1），只在这类没有地址的行上发生。
   *
   * @returns true 表示已经接手跳转，调用方不要再自己跳
   */
  var RUN_FRESH_MS = 10 * 60 * 1000;
  function openNewestRunIfFresh(full, when) {
    var t = Date.parse(when || '');
    if (!t || Date.now() - t > RUN_FRESH_MS) return false;
    UI.loading(true);
    window.API.get('/repos/' + full + '/actions/runs', { per_page: 1 }, { cache: 0 }).then(function (r) {
      UI.loading(false);
      var run = ((r.data && r.data.workflow_runs) || [])[0];
      if (run && run.id) {
        UI.toast(window.I18n.t('这条通知没有详情地址，已打开最近一次运行'));
        window.Router.go('/' + full + '/actions/' + run.id);
      } else {
        UI.toast(window.I18n.t('这条通知没有详情地址，已打开 Actions 列表'));
        window.Router.go('/' + full + '/actions');
      }
    }).catch(function () {
      UI.loading(false);
      window.Router.go('/' + full + '/actions');
    });
    return true;
  }

  /**
   * 按 thread.subject.url 直接进对应详情页。
   *
   * 通知的线程对象长这样：
   *   { id, unread, subject: { title, type, url, latest_comment_url }, repository: { full_name } }
   * subject.url 指向真对象：/repos/o/r/issues/12、/pulls/7、/commits/{sha}、
   * /releases/{id}、/check-suites/{id}、/discussions/3 …
   * 这里只做「URL → 站内路由」的映射，不发请求（发布要 tag 才多问一次）。
   *
   * @returns true 表示已经处理（调用方不要再走 openSubject）
   */
  function openThreadSubject(subj, type, full) {
    var surl = subj && subj.url;
    if (!surl) return false;
    var m;

    /* 议题 / PR：同一个 url 形状，靠 subject.type 区分 */
    if ((m = surl.match(/\/repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/(\d+)/))) {
      var isPr = type === 'PullRequest' || /\/pulls\//.test(surl);
      window.Router.go('/' + m[1] + (isPr ? '/pull/' : '/issues/') + m[2]);
      return true;
    }
    /* 提交 */
    if ((m = surl.match(/\/repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]{7,40})/))) {
      window.Router.go('/' + m[1] + '/commit/' + m[2]);
      return true;
    }
    /* 发布：站内发布页按 ?tag= 定位，得先问一次 tag_name */
    if ((m = surl.match(/\/repos\/([^/]+\/[^/]+)\/releases\/(\d+)/))) {
      var repo = m[1];
      window.API.get(surl.replace('https://api.github.com', '')).then(function (r) {
        var tag = r.data && r.data.tag_name;
        window.Router.go('/' + repo + '/releases' + (tag ? '?tag=' + encodeURIComponent(tag) : ''));
      }).catch(function () {
        window.Router.go('/' + repo + '/releases');
      });
      return true;
    }
    /* Actions：运行 id 能直接进运行详情；check-suite / check-run 的 id 不是运行 id，
       先问一次拿 head_sha，剩下的交给 openSubject 那套「按 head_sha 反查运行」。 */
    if ((m = surl.match(/\/repos\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)/))) {
      window.Router.go('/' + m[1] + '/actions/' + m[2]);
      return true;
    }
    if ((m = surl.match(/\/repos\/([^/]+\/[^/]+)\/check-(?:suites|runs)\/(\d+)/))) {
      var repoFull = m[1];
      window.API.get(surl.replace('https://api.github.com', '')).then(function (r) {
        openSubject(type, r.data || {}, surl, repoFull);
      }).catch(function () {
        window.Router.go('/' + repoFull + '/actions');
      });
      return true;
    }
    /* 讨论：站内没有页面，交给系统浏览器（走统一外链确认） */
    if ((m = surl.match(/\/repos\/([^/]+\/[^/]+)\/discussions\/(\d+)/))) {
      window.openWeb('https://github.com/' + m[1] + '/discussions/' + m[2]);
      return true;
    }
    return false;
  }

  function isActionsType(type) {
    return type === 'CheckSuite' || type === 'WorkflowRun';
  }

  /** 把「打开一条通知」真正落地成一次跳转 */
  function openSubject(type, d, url, full) {
    full = full || repoOfApiUrl(d.url || url) || (d.repository && d.repository.full_name) || '';
    var html = d.html_url || '';

    /* ① 议题 / PR / 讨论 —— 前两个站内有页面，讨论没有 */
    var m = html.match(/github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/);
    if (m) {
      window.Router.go('/' + m[1] + '/' + (m[2] === 'pull' ? 'pull/' : 'issues/') + m[3]);
      return;
    }

    /* ② Actions：CheckSuite 的 id 不是运行 id，得反查一次 ——
       /actions/runs?head_sha= 是官方唯一能按提交定位运行的过滤条件 */
    if (isActionsType(type)) {
      var rm = html.match(/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)/);
      if (rm) { window.Router.go('/' + rm[1] + '/actions/' + rm[2]); return; }
      var sha = d.head_sha || d.head_commit && d.head_commit.id || '';
      if (full && sha) {
        UI.loading(true);
        window.API.get('/repos/' + full + '/actions/runs', { head_sha: sha, per_page: 5 }, { cache: 0 })
          .then(function (r) {
            UI.loading(false);
            var runs = (r.data && r.data.workflow_runs) || [];
            if (runs.length) window.Router.go('/' + full + '/actions/' + runs[0].id);
            else window.Router.go('/' + full + '/commit/' + sha);
          })
          .catch(function () {
            UI.loading(false);
            window.Router.go('/' + full + '/commit/' + sha);
          });
        return;
      }
      if (d.pull_requests && d.pull_requests.length && d.pull_requests[0].number) {
        window.Router.go('/' + full + '/pull/' + d.pull_requests[0].number);
        return;
      }
      if (full) { window.Router.go('/' + full + '/actions'); return; }
    }

    /* ③ 发布：标签名常带斜杠，走 ?tag= 才不会被拆段 */
    var rl = html.match(/github\.com\/([^/]+\/[^/]+)\/releases\/tag\/(.+)$/);
    if (rl) { window.Router.go('/' + rl[1] + '/releases?tag=' + encodeURIComponent(decodeURIComponent(rl[2]))); return; }

    /* ④ 提交 */
    if (d.sha) { window.Router.go('/' + full + '/commit/' + d.sha); return; }

    /* ⑤ 剩下的一律按链接类型分流（站内 / 下载 / 系统浏览器） */
    if (html) {
      var hit = (window.GhLink && window.GhLink.parse) ? window.GhLink.parse(html) : null;
      if (hit && hit.kind === 'route') { window.Router.go(hit.path); return; }
      if (hit && hit.kind === 'download' && window.Native && window.Native.downloadFile) {
        window.Native.downloadFile(hit.url, hit.name, {
          headers: window.Native.authHeaders ? window.Native.authHeaders() : null
        });
        return;
      }
      window.openWeb((hit && hit.url) || html);
      return;
    }
    var w = webUrlOfSubject(url, full, type);
    if (w) { window.openWeb(w); return; }
    UI.toast(window.I18n.t("暂不支持打开该类型"));
  }

  /**
   * 通知的 subject.url 是 api 地址，推一个能看的网页地址出来。
   *
   * 议题 / PR / 提交 / 发布 / 讨论 的 api 与网页路径同形，直接换域名即可；
   * 安全告警和 check-suite 没有对应网页页，给仓库里的目录页。
   * @returns 网页地址，推不出来给空串
   */
  function webUrlOfSubject(apiUrl, full, type) {
    if (!apiUrl || apiUrl.indexOf('api.github.com') < 0) return '';
    var path = apiUrl.replace('https://api.github.com', '');
    var m;
    if ((m = path.match(/^\/repos\/([^/]+\/[^/]+)\/(?:vulnerability-alerts|dependabot)/))) {
      return 'https://github.com/' + m[1] + '/security/dependabot';
    }
    if ((m = path.match(/^\/repos\/([^/]+\/[^/]+)\/(?:check-suites|check-runs|actions)/))) {
      return 'https://github.com/' + m[1] + '/actions';
    }
    if ((m = path.match(/^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)/))) {
      return 'https://github.com/' + m[1] + '/pull/' + m[2];
    }
    if (/^\/repos\/[^/]+\/[^/]+\/(?:issues|commits|releases|discussions)/.test(path)) {
      return 'https://github.com' + path.replace(/^\/repos/, '');
    }
    if (full) return 'https://github.com/' + full;
    return '';
  }

  /* ================= 搜索 ================= */
  /* label 存的是中文原句（也就是词条键），**不要在模块加载时就 t()** ——
     那份常量只会求值一次，切语言之后 chip 永远停在上一次的语言（1.3.94 修）。
     渲染时再 t()，见下面的 SEARCH_TABS.map。 */
  var SEARCH_TABS = [
    { key: 'repositories', label: '仓库', ep: '/search/repositories' },
    { key: 'users', label: '用户', ep: '/search/users' },
    { key: 'issues', label: '议题', ep: '/search/issues' },
    { key: 'code', label: '代码', ep: '/search/code' },
    { key: 'commits', label: '提交', ep: '/search/commits' },
    { key: 'topics', label: '话题', ep: '/search/topics' }
  ];

  /* ----------------------------------------------------------------
   * 搜索结果的「瘦身」与「上限」
   *
   * GitHub 返回的每一条搜索结果是个完整的 API 对象：仓库有 83 个顶层字段
   * （owner 里再套 19 个），实测单条 JSON 平均 5456 字节。而这一页要画的
   * 只有仓库名、描述、语言、Star、Fork、更新时间这几个。
   *
   * 更麻烦的是 SEARCH_STATE 是会一直攒的：它是「多个关键词 → 各自的结果」
   * 的缓存，只有再次搜到完全同一个 key 才会被覆盖，除此之外从来没人删过它。
   * 以前敲一个词就往里丢一份 30 条 × 5.4KB 的完整对象，换十个词就是 1.6MB，
   * 同一个词翻到 GitHub 的 1000 条上限则是 5.2MB（堆里接近 16MB）。
   *
   * 这笔账涨到最后就是「用着用着，界面突然变成一张不会动的图」：
   * WebView 的渲染进程吃满内存被系统杀掉。下面的瘦身 + 上限就是堵这个口子。
   *
   * 瘦身只挑渲染真正用到的字段，实测 5456B → 约 150B，掉到原来的 1/36，
   * 而界面上一个字都不会少。
   * ---------------------------------------------------------------- */
  var SEARCH_SLIM = {
    repositories: function (r) {
      return { full_name: r.full_name, private: r.private, description: r.description,
        language: r.language, stargazers_count: r.stargazers_count,
        forks_count: r.forks_count, updated_at: r.updated_at };
    },
    users: function (u) {
      return { login: u.login, avatar_url: u.avatar_url, type: u.type, id: u.id };
    },
    topics: function (t) {
      return { name: t.name, display_name: t.display_name, short_description: t.short_description };
    },
    code: function (c) {
      // 代码搜索每一条里都嵌着一个完整仓库对象，这一项省得最多
      return { name: c.name, path: c.path,
        repository: c.repository ? { full_name: c.repository.full_name,
          default_branch: c.repository.default_branch } : null };
    },
    commits: function (c) {
      return { sha: c.sha,
        commit: { message: c.commit && c.commit.message,
          author: c.commit && c.commit.author ? { name: c.commit.author.name } : null },
        repository: c.repository ? { full_name: c.repository.full_name } : null };
    },
    issues: function (i) {
      return { repository_url: i.repository_url, number: i.number,
        pull_request: i.pull_request, state: i.state, title: i.title,
        created_at: i.created_at, comments: i.comments };
    }
  };
  function slimItems(type, items) {
    var f = SEARCH_SLIM[type];
    if (!f) return items;
    var out = new Array(items.length);
    for (var i = 0; i < items.length; i++) out[i] = f(items[i]);
    return out;
  }

  /* SEARCH_STATE 的容量上限：留够「几个关键词来回切」的份儿，
   * 而不是让它随手写下去。淘汰最久没被碰过的那一份。 */
  var SEARCH_STATE_MAX = 8;
  function touchSearchState(k) {
    /* SEARCH_STATE 是 Object.create(null)，Object.keys 拿到的顺序就是写入顺序，
     * 第一个是最老的。刚用过的一份不许被淘汰 —— 否则「点加载更多」翻一半
     * 会把正在看的那份结果踢出去。 */
    var keys = Object.keys(SEARCH_STATE);
    if (keys.length <= SEARCH_STATE_MAX) return;
    var drop = keys.slice(0, keys.length - SEARCH_STATE_MAX);
    for (var j = 0; j < drop.length; j++) {
      if (drop[j] !== k) delete SEARCH_STATE[drop[j]];
    }
  }

  /* ----------------------------------------------------------------
   * 搜索的结果区是原地 innerHTML 重建的，不走 Router —— 没有 pushState、
   * 也没有 hashchange。翻译那边据此判断「页面换了」的两个信号一个都不会响，
   * 唯一能感知的通道只剩 MutationObserver 的兜底链，而它在最后一次改动
   * 之后还要再等一拍才动手。那段等待直接叠加在「900ms 防抖 + GitHub
   * 搜索往返」后面，就是「搜索出来的结果翻译特别慢」的主体。
   * 所以每处重画后面都要补一句 touchTran()：先让缓存里的中文回来，
   * 剩下的新段再走常规流程（详见 translate.js 的 refresh）。
   * ---------------------------------------------------------------- */
  function touchTran(box) {
    try { if (box && window.UI) window.UI.noticeRefresh(box); } catch (e) {
     }
  }

  /* ----------------------------------------------------------------
   * 排序与筛选
   *
   * 以前搜索页只传 q + per_page + page，一个筛选条件都没有 ——
   * 网页端那个 Filter 按钮和 Sort by 菜单在这儿完全缺席。
   *
   * GitHub 的搜索排序是 sort + order 两个参数配合：
   *   Best match  = 不传 sort（默认相关度）
   *   Most stars  = sort=stars&order=desc
   *   Fewest stars= sort=stars&order=asc
   *   其余同理
   * 而且 sort 并非所有类型都支持 —— users / topics 没有 stars/forks 这些维度，
   * 只有 repositories / issues / commits 能用。所以下面按类型给出可用项，
   * 不支持的就不显示，免得点了没反应。
   *
   * 筛选走的是【限定符拼进 q】这条路，和网页端一样：
   *   语言        -> language:java
   *   星级        -> stars:>=100
   *   Fork 数     -> forks:>=10
   *   更新时间    -> pushed:>=2026-01-01
   *   只看未归档  -> archived:false
   *   许可证      -> license:mit
   * 这样不用额外的 API 参数，且和用户自己敲的限定符天然共存。
   * ---------------------------------------------------------------- */
  var SORT_OPTIONS = {
    repositories: [
      { key: '', label: window.I18n.t('最佳匹配') },
      { key: 'stars-desc', label: window.I18n.t("Star 最多") },
      { key: 'stars-asc', label: window.I18n.t("Star 最少") },
      { key: 'forks-desc', label: window.I18n.t("Fork 最多") },
      { key: 'forks-asc', label: window.I18n.t("Fork 最少") },
      { key: 'updated-desc', label: window.I18n.t('最近更新') },
      { key: 'updated-asc', label: window.I18n.t("最久未更新") },
      { key: 'help-wanted-issues-desc', label: window.I18n.t("最需要帮助") }
    ],
    issues: [
      { key: '', label: window.I18n.t('最佳匹配') },
      { key: 'created-desc', label: window.I18n.t('最新创建') },
      { key: 'created-asc', label: window.I18n.t("最早创建") },
      { key: 'updated-desc', label: window.I18n.t('最近更新') },
      { key: 'comments-desc', label: window.I18n.t('评论最多') },
      { key: 'reactions-desc', label: window.I18n.t("点赞最多") },
      { key: 'reactions-+1-desc', label: window.I18n.t("👍 最多") },
      { key: 'interactions-desc', label: window.I18n.t("互动最多") }
    ],
    commits: [
      { key: '', label: window.I18n.t('最佳匹配') },
      { key: 'committer-date-desc', label: window.I18n.t("最新提交") },
      { key: 'committer-date-asc', label: window.I18n.t("最早提交") }
    ]
  };
  // users / code / topics 不支持 sort，一律不显示排序入口
  function sortOptionsFor(type) { return SORT_OPTIONS[type] || null; }

  /** 'stars-desc' -> { sort:'stars', order:'desc' }；'' -> {}
   *  只给了字段没给方向时按 GitHub 默认降序处理。 */
  function parseSort(key) {
    if (!key) return {};
    var i = key.lastIndexOf('-');
    if (i < 0) return { sort: key, order: 'desc' };
    return { sort: key.substring(0, i), order: key.substring(i + 1) };
  }

  /** 常用语言（网页端下拉里的前几项，够用且不用请求接口） */
  var TOP_LANGS = [
    'JavaScript', 'TypeScript', 'Python', 'Java', 'Go', 'C', 'C++', 'C#',
    'Rust', 'PHP', 'Ruby', 'Swift', 'Kotlin', 'Dart', 'Shell', 'HTML', 'CSS', 'Vue'
  ];
  var LICENSE_OPTIONS = [
    { key: 'mit', label: 'MIT' },
    { key: 'apache-2.0', label: 'Apache-2.0' },
    { key: 'gpl-3.0', label: 'GPL-3.0' },
    { key: 'bsd-3-clause', label: 'BSD-3-Clause' },
    { key: 'mpl-2.0', label: 'MPL-2.0' },
    { key: 'unlicense', label: 'Unlicense' }
  ];
  var STAR_RANGES = [
    { key: '>=1', label: '≥ 1' },
    { key: '>=10', label: '≥ 10' },
    { key: '>=100', label: '≥ 100' },
    { key: '>=1000', label: '≥ 1,000' },
    { key: '>=10000', label: '≥ 10,000' },
    { key: '>=50000', label: '≥ 50,000' }
  ];
  var FORK_RANGES = [
    { key: '>=1', label: '≥ 1' },
    { key: '>=10', label: '≥ 10' },
    { key: '>=100', label: '≥ 100' },
    { key: '>=1000', label: '≥ 1,000' }
  ];
  /* 只存中文原句，可选项目标渲染时才 t()（理由同 page-repo 的 TABS） */
  var PUSH_RANGES = [
    { key: '1d', label: '今天' },
    { key: '7d', label: '最近一周' },
    { key: '30d', label: '最近一月' },
    { key: '90d', label: '最近三月' },
    { key: '1y', label: '最近一年' }
  ];
  /** 相对时间 -> 具体的 pushed: 日期（GitHub 只认日期，不认 "7d"） */
  function pushQualifier(rel) {
    var days = { '1d': 1, '7d': 7, '30d': 30, '90d': 90, '1y': 365 }[rel];
    if (!days) return '';
    var d = new Date(Date.now() - days * 86400000);
    var iso = d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
    return 'pushed:>=' + iso;
  }

  /* ───────── 简介字符数上限（本地条件） ─────────
   *
   * GitHub 的搜索限定符里**没有**「按简介长度筛」这一项（`in:description`
   * 只能限定「在简介里找这个词」，不能限长度）。所以这个条件不可能拼进 q，
   * 它只能是一条**本地条件**：把结果取回来之后，再把简介超长的那些滤掉。
   *
   * 为什么还叫「首要条件」：它在面板里排第一行，而且是**先于所有服务端条件
   * 生效的第一道闸** —— 拉回来的一页先按它过一遍，过不了的直接不进列表。
   * 代价也写在明面上：服务端不知道这个条件，所以「共 N 条结果」仍是 GitHub
   * 的口径，被滤掉的那部分在「已加载 x 条」里能看出来（见 renderResults）。
   *
   * 留空 = 不筛；上限 1000 字符（GitHub 简介本身最长约 350，给个余量）。
   */
  var DESC_MAX_CAP = 1000;
  /* 上限记在本地（键 search_desc_max）：它是「设置项」而不是一次性的筛选，
     下次进搜索页仍然生效。「清除筛选」会把它一起清掉 —— 否则清完了还按旧值
     筛，用户只会以为筛选坏了。 */
  var DESC_MAX_KEY = 'search_desc_max';

  function rememberedDescMax() {
    try {
      var v = window.Store.getJSON(DESC_MAX_KEY, '');
      return v == null ? '' : String(v);
    } catch (e) { return ''; }
  }

  function rememberDescMax(v) {
    try { window.Store.setJSON(DESC_MAX_KEY, v == null ? '' : String(v)); } catch (e) { }
  }

  /** 取出生效的上限；-1 表示不筛（留空 / 脏值 / 非仓库页签） */
  function descMaxValue(f) {
    if (!f) return -1;
    var raw = String(f.descMax == null ? '' : f.descMax).trim();
    if (!raw) return -1;
    var n = parseInt(raw, 10);
    if (!isFinite(n)) return -1;
    if (n < 0) n = 0;
    if (n > DESC_MAX_CAP) n = DESC_MAX_CAP;
    return n;
  }

  /** 只保留「简介长度 ≤ 上限」的仓库；返回 {items, cut, cap}（cut = 被滤掉几条） */
  function applyDescMax(type, items, f) {
    var cap = type === 'repositories' ? descMaxValue(f) : -1;
    if (cap < 0) return { items: items, cut: 0, cap: -1 };
    var out = [], cut = 0;
    (items || []).forEach(function (r) {
      /* 没写简介的算 0 字，必然通过 —— 这是个「上限」，不是「必须有简介」 */
      var d = (r && typeof r.description === 'string') ? r.description : '';
      if (d.length <= cap) out.push(r); else cut++;
    });
    return { items: out, cut: cut, cap: cap };
  }

  /**
   * 把筛选条件拼进查询串。
   * 已有的同名前缀先摘掉，避免用户敲了 language:go 又选一次语言导致条件打架。
   */
  function composeQuery(q, f) {
    var base = String(q || '');
    var quals = [];
    function strip(prefix) {
      // 删掉「前缀:值」形式的既有条件（值里不含空格）
      base = base.replace(new RegExp('(^|\\s)' + prefix + ':\\S+', 'gi'), ' ').trim();
    }
    if (f.lang) { strip('language'); quals.push('language:' + f.lang); }
    if (f.stars) { strip('stars'); quals.push('stars:' + f.stars); }
    if (f.forks) { strip('forks'); quals.push('forks:' + f.forks); }
    if (f.pushed) { strip('pushed'); var pq = pushQualifier(f.pushed); if (pq) quals.push(pq); }
    if (f.license) { strip('license'); quals.push('license:' + f.license); }
    if (f.archived === 'exclude') { strip('archived'); quals.push('archived:false'); }
    if (f.archived === 'only') { strip('archived'); quals.push('archived:true'); }
    /* 简介字符数上限（f.descMax）**不进 q**：GitHub 没有这个限定符，
       拼进去就是一条 422。它是本地条件，见 applyDescMax。 */
    base = base.replace(/\s+/g, ' ').trim();
    return [base].concat(quals).filter(Boolean).join(' ');
  }

  /** 筛选条件里有没有生效的项（决定是否显示「清除筛选」） */
  function hasFilters(f) {
    return !!(f.lang || f.stars || f.forks || f.pushed || f.license || f.archived
      || descMaxValue(f) >= 0);
  }
  /** 生效条数，显示在 Filter 按钮上 */
  function filterCount(f) {
    var n = 0;
    ['lang', 'stars', 'forks', 'pushed', 'license', 'archived'].forEach(function (k) { if (f[k]) n++; });
    if (descMaxValue(f) >= 0) n++;      /* 本地条件也计入按钮上的角标 */
    return n;
  }
  /** 从 ctx.query 里取出筛选条件 */
  function readFilters(query) {
    return {
      lang: query.f_lang || '', stars: query.f_stars || '', forks: query.f_forks || '',
      pushed: query.f_pushed || '', license: query.f_license || '', archived: query.f_archived || '',
      /* URL 里没写就回落到记住的值（设置项语义）；写了就以 URL 为准 */
      descMax: (query.f_desc_max != null && query.f_desc_max !== '')
        ? query.f_desc_max : rememberedDescMax(),
      sort: query.sort || ''
    };
  }

  /* 各搜索类型认哪些限定符 / 排序。
   *
   * GitHub 对「这个类型不认的 qualifier」不是忽略，而是直接拒绝整条查询
   * （422，报「搜索语法有误」）。于是在「仓库」页签下选了「语言：Python +
   * Star ≥ 100」，切到「用户」时如果把这些原样带走，发过去的就是一条必然
   * 报错的查询串 —— 用户只会看到「搜索语法有误」，而那两个条件其实是他自己
   * 在上一个页签里设的。
   * 排序同理：只有仓库 / 议题 / 提交三档认得 sort，其余三档带上就是废参数。 */
  var TYPE_QUALS = {
    /* descMax 是本地条件（GitHub 无此限定符），但同样只在仓库页签里有意义 */
    repositories: ['lang', 'stars', 'forks', 'pushed', 'license', 'archived', 'descMax'],
    code: ['lang'],
    issues: [], commits: [], users: [], topics: []
  };
  /** 按目标类型裁一遍筛选与排序，只留下它还认得的那些 */
  function pruneFilters(f, type) {
    var allow = TYPE_QUALS[type] || [];
    var out = { lang: '', stars: '', forks: '', pushed: '', license: '', archived: '', descMax: '', sort: '' };
    allow.forEach(function (k) { out[k] = f[k] || ''; });
    var list = sortOptionsFor(type) || [];
    if (f.sort && list.some(function (x) { return x.key === f.sort; })) out.sort = f.sort;
    return out;
  }
  /*
   * 搜索结果：分页 + 结果缓存
   *
   * 以前只拉第 1 页 30 条，而且没有翻页入口 —— 议题 #1「只显示一栏无法继续加载」。
   * 另外点进详情再返回时，Router 会把整个 view 重建并回到顶部，
   * 于是「返回后又要重新搜一遍、还停在顶部」—— 议题 #2。
   * 现在：结果按「类型::关键词」缓存，返回时直接还原；底部给「加载更多」翻页。
   */
  var SEARCH_PER_PAGE = 30;
  var SEARCH_STATE = Object.create(null);   // key -> { items, total, page, done, loading }
  /* 请求票据：每发起一次搜索自增，回来的结果对不上号就丢弃。
     没有它的话，「打字快一点 + 网络慢一点」时，先发的慢请求
     后到，会把新关键词的结果覆盖掉。 */
  var loadSeq = 0;
  /* 渲染实例：每进一次搜索页就换一个新的，用来判断「回来的结果还属不属于当前页面」。
   *
   * 这里原先比的是地址栏字符串，那是不成立的：在输入框里改词、按回车、让节流自动搜，
   * 走的都是 doSearch()，页面不会跳转，地址栏一动不动；而 navQs() 拼出来的目标串
   * 恒带 type —— 两者永远不相等，结果全被判成「过期」丢掉，界面就一直停在骨架屏，
   * 非得切一下页签（那时才更新地址栏）才肯显示。
   *
   * 换词导致的过期由 loadSeq 兜着，这里只管「页面是不是被换走了」。 */
  var renderSeq = null;
  /** GitHub 搜索最多返回 1000 条，翻页翻不过去 */
  function searchCap(total) { return Math.max(0, Math.min(total || 0, 1000)); }

  P.search = {
    tab: 'search',
    title: function () { return window.I18n.t("搜索"); },
    render: function (ctx, host) {
      var q = ctx.query.q || '';
      var type = ctx.query.type || 'repositories';
      var f = readFilters(ctx.query);
      var hist = window.Store.getJSON('gh_search_hist', []);
      // 真实发给 GitHub 的查询串 = 关键词 + 筛选限定符
      var effQ = composeQuery(q, f);
      var sorts = sortOptionsFor(type);

      host.innerHTML =
        '<div class="search-bar">' +
        /* 搜索框统一走 UI.searchBox（放大镜 + 输入 + 清除），接线走 UI.onSearch。
           这段 markup 以前在搜索页、仓库列表、Star 列表、分支选择里各写一遍。 */
        UI.searchBox({ id: 'q', value: q, placeholder: window.I18n.t('搜索仓库、用户、代码…'), clearId: 'clr' }) +
        '<button class="btn" id="go">' + window.I18n.t('搜索') + '</button>' +
        '</div>' +
        /* GitHub 链接的「直接打开」提示条。
           位置放在类型页签之上而不是结果区里：它是「这一次输入的东西」
           而不是搜索的设置或结果，塞在下面会被当成一条搜索结果。 */
        '<div class="openlink" id="olwrap" hidden></div>' +
        '<div class="chips" id="tabs">' + SEARCH_TABS.map(function (t) {
          return '<span class="chip' + (t.key === type ? ' active' : '') + '" data-k="' + t.key + '">' + U.esc(window.I18n.t(t.label)) + '</span>';
        }).join('') + '</div>' +
        // 排序 + 筛选条：固定占位，可见性也跟着输入框走（见 syncToolbar）
        '<div class="chips" id="sflt"' + (q ? '' : ' hidden') + '>' +
        (sorts ? '<span class="chip' + (f.sort ? ' active' : '') + '" id="f-sort">' +
          window.icon('filter', 13) + '<span id="f-sorttext">' +
          U.esc(f.sort ? sortLabel(type, f.sort) : (type === 'repositories' ? window.I18n.t('最佳匹配') : window.I18n.t('排序'))) +
          '</span></span>' : '') +
        '<span class="chip' + (filterCount(f) ? ' active' : '') + '" id="f-open">' +
        window.icon('three-bars', 13) + window.I18n.t("筛选") +
        (filterCount(f) ? ' ' + filterCount(f) : '') + '</span>' +
        (hasFilters(f) ? '<span class="chip" id="f-reset">' + window.icon('x', 13) + window.I18n.t('清除筛选</span>') : '') +
        '</div>' +
        '<div class="fnote" id="f-sortnote"' + (effQ && f.sort ? '' : ' hidden') + '>' +
        window.icon('arrow-up', 12) + ' ' + window.I18n.t('按「') + '<span id="f-sortlabel">' + U.esc(sortLabel(type, f.sort)) + '</span>' + window.I18n.t('」排序') + '</div>' +
        '<div class="fnote" id="f-eqnote"' + (effQ && hasFilters(f) ? '' : ' hidden') + '>' +
        window.icon('search', 12) + ' ' + window.I18n.t('实际搜索：') + '<span class="mono" id="f-eqtext">' + U.esc(effQ) + '</span></div>' +
        '<div id="sres">' + (q ? UI.skeleton(4) : renderHistory(hist)) + '</div>';

      // 本次渲染的身份：结果回来时拿它对一下，页面换过就不要这份数据了
      var myRender = (renderSeq = {});
      /* 搜索框里那条「直接打开」当前对应的链接（没有就是 null）。
         ⚠️ 这行必须留在**所有调用之前**：var 会被提升到函数顶部，但初值
         `= null` 是原地执行的 —— 把它写在 syncOpenLink 的调用点下面，
         render 走到那行时就会把刚算出来的结果冲掉，点下去自然是空的。 */
      var curHit = null;
      var input = UI.$('#q', host);

      /* 工具栏可见性 = 输入框里有没有字。
       *
       * 以前这三样（清除按钮、搜索按钮、排序筛选条）是渲染时按地址栏的 q 一次性
       * 拼进去的：q 为空就不生成。可用户经常是「先在搜索页打字、再回车」——
       * 这条路走的是 doSearch()，页面不跳转、地址栏一动不动，于是那三样永远不出现，
       * 只有切换到别的页签再切回来（那时才会重新渲染）才冒出来。
       * 现在改成不管 q 空不空都先渲染出来，再由这里按输入框的实际内容切换显隐，
       * 打字、清空、贴入、语音输入统统即时生效。 */
      function syncToolbar() {
        var has = !!input.value.trim();
        var clr = UI.$('#clr', host);
        if (clr) clr.hidden = !has;
        var go = UI.$('#go', host);
        if (go) go.hidden = !has;
        var flt = UI.$('#sflt', host);
        if (flt) flt.hidden = !has;
      }

      /** 更新「排序」按钮上的文字（'最佳匹配' / 具体排序名） */
      function paintSortChip() {
        var t = UI.$('#f-sorttext', host);
        if (!t) return;
        t.textContent = f.sort ? sortLabel(type, f.sort)
          : (type === 'repositories' ? window.I18n.t('最佳匹配') : window.I18n.t('排序'));
      }

      /** 刷新两条说明文字（排序 / 实际搜索式）的显隐与内容 */
      function syncNotes() {
        var text = input.value.trim();
        var eq = composeQuery(text, f);
        paintSortChip();
        var sn = UI.$('#f-sortnote', host);
        if (sn) {
          sn.hidden = !(eq && f.sort);
          var sl = UI.$('#f-sortlabel', host);
          if (sl) sl.textContent = sortLabel(type, f.sort);
        }
        var en = UI.$('#f-eqnote', host);
        if (en) {
          var show = !!(eq && (hasFilters(f) || f.sort));
          en.hidden = !show;
          var et = UI.$('#f-eqtext', host);
          if (et) et.textContent = eq;
        }
      }

      input.onkeydown = function (e) { if (e.key === 'Enter') doSearch(input.value.trim()); };
      if (UI.$('#go', host)) UI.$('#go', host).onclick = function () { doSearch(input.value.trim()); };
      if (UI.$('#clr', host)) UI.$('#clr', host).onclick = function () {
        // 清空而不是跳走：跳走要重建整个 view，输入框里已有筛选条件时也会被一并清掉
        input.value = '';
        syncToolbar();
        syncNotes();
        syncOpenLink();
        /* 只清不搜 —— 用户可能只是想把词删掉重打。
           若刚才已经搜过，这里把结果区退回历史记录，跟「地址栏 q 为空」的样子一致。 */
        var box = sres();
        if (box) box.innerHTML = renderHistory(window.Store.getJSON('gh_search_hist', []));
        bindHistory(host, input, type);
        try { input.focus(); } catch (e) {
     }
      };
      syncToolbar();
      syncNotes();
      syncOpenLink();     // 刚进来时输入框里可能就带着链接（比如别处跳来的 ?q=）
      bindHistory(host, input, type);
      /* 输入框里改词只影响关键词，保留筛选条件。
       *
       * 节流从 500ms 提到 900ms：GitHub 搜索一次要好几秒，
       * 边打字边搜只会把并发配额和线程都占满，后面的请求全在排队，
       * 结果是「越打越慢」。宁可等手停下来再发一次。
       * 另外至少 3 个字才触发，两个字以内的搜索命中太宽、也没意义。 */
      input.oninput = U.debounce(function () {
        var v = input.value.trim();
        /* 链接不自动跳：粘贴完还需要半秒就甩走的体验太吓人 ——
           用户可以自己决定（点提示条 / 回车 / 点「搜索」）。
           这里的防抖只是「手停下来自动搜」，跳转必须是主动动作。 */
        if (window.GhLink && window.GhLink.parse(v)) return;
        if (v.length > 2 && v !== q) doSearch(v, true);
      }, 900);
      /* 上面那个是防抖的（等手停下才发请求），而按钮显隐必须跟手 ——
         打字、退格、粘贴、语音输入都要立刻反映，所以这里单独挂一个不防抖的。 */
      input.addEventListener('input', function () { syncToolbar(); syncNotes(); syncOpenLink(); });
      UI.$$('#tabs .chip', host).forEach(function (c) {
        c.onclick = function () {
          var k = c.getAttribute('data-k');
          /* 代码搜索的鉴权门槛和其它几个不一样：GitHub 的 Code Search
             必须带 token，匿名调用直接 401。其它 tab 匿名也能搜 */
          if (k === 'code' && !window.Session.isLogin) {
            return UI.confirm(window.I18n.t("代码搜索需要登录"),
              window.I18n.t('GitHub 的代码搜索接口只对已登录用户开放，匿名调用会被拒绝。\n\n登录之后就能直接搜别人仓库里的代码。'),
              window.I18n.t('去登录')).then(function (ok) { if (ok) window.Router.go('/login'); });
          }
          /* 换页签 = 换一套搜索语法：先按新类型裁一遍筛选与排序，
             不然会把上一个类型才认得的条件带过去（见 pruneFilters 的注释）。 */
          window.Router.go('/search?' + navQs(input.value.trim(), k, pruneFilters(f, k)));
        };
      });
      bindSearchFilters(host, q, type, f, input);
      function sres() { return UI.$('#sres', host); }

      /* 已有缓存就直接还原：从详情页返回时不再重新请求、也不再跳回顶部。
         缓存键要带上「排序 + 筛选」，否则改了筛选会命中旧结果。 */
      if (q) {
        var ck = cacheKey(type, effQ, f.sort);
        var cached = SEARCH_STATE[ck];
        if (cached && cached.items && cached.items.length) {
          sres().innerHTML = renderResults(type, cached, q, f);
          window.bindHashLinks(sres());
          bindRepoCards(sres());
          bindMore(sres());
          touchTran(sres());          // 这些结果多半译过：先让中文回来
        } else {
          loadPage(q, 1, false);
        }
      }

      /* ---------------- 搜索框里贴进来的 GitHub 链接 ---------------- */

      /**
       * 按输入框里的内容重画那条「直接打开」提示。
       *
       * 只在「整串都是一条 GitHub 链接」时才亮出来 —— 半句 search 词里
       * 夹一个链接不算数（ghlink.js 那边也是这么判的），
       * 否则打字打到一半就会有一条提示跳来跳去。
       */
      function syncOpenLink() {
        var wrap = UI.$('#olwrap', host);
        if (!wrap) return;
        var text = input.value.trim();
        curHit = (window.GhLink && text) ? window.GhLink.parse(text) : null;
        if (!curHit) { wrap.hidden = true; wrap.innerHTML = ''; return; }
        wrap.hidden = false;
        wrap.innerHTML =
          '<button class="ol-go" id="olgo">' +
          window.icon(curHit.kind === 'download' ? 'download'
            : (curHit.kind === 'external' ? 'link-external' : 'link'), 18) +
          '<span class="ol-main"><span class="ol-title">' + U.esc(curHit.label) + '</span>' +
          '<span class="ol-sub mono">' + U.esc(curHit.sub) + '</span></span>' +
          window.icon('chevron-right', 16) + '</button>' +
          window.I18n.t('<button class="ol-alt" id="olalt">仍然搜索</button>');
        UI.$('#olgo', wrap).onclick = function () { openHit(curHit); };
        /* 「仍然搜索」是给「我确实就想搜这串 URL」留的出口 ——
           默认行为是打开，但把这条路彻底堵死同样不合理。 */
        UI.$('#olalt', wrap).onclick = function () {
          wrap.hidden = true;
          curHit = null;
          runSearch(input.value.trim());
        };
      }

      /** 按识别结果执行：跳转 / 系统浏览器 / 下载 */
      function openHit(hit) {
        if (!hit) return;
        if (hit.kind === 'route') { window.Router.go(hit.path); return; }
        if (hit.kind === 'external') {
          if (window.Native && window.Native.openInApp) window.Native.openInApp(hit.url, 'GitHub');
          else window.open(hit.url, '_blank');
          return;
        }
        /* 下载走原生通道而不是丢给浏览器：浏览器的下载管理器受 SAF（分区存储）
           限制，下完了还得去浏览器里翻；原生这条是 App 自己的下载管理，
           发布详情页那份 APK 也是这么下的，行为必须一致。
           认证头照带上 —— 私有仓库的附件、API 给出的直链都需要它。 */
        if (hit.kind === 'download' && window.Native && window.Native.downloadFile) {
          window.Native.downloadFile(hit.url, hit.name, { headers: window.Native.authHeaders() });
        }
      }

      function doSearch(text, keepFocus) {
        if (!text) return;
        /* 链接优先：粘一条链接进来通常是想「打开它」，不是想搜这串 URL。
           命中就走，不写搜索历史 —— 那一长串 https://… 躺在历史里只会碍事。 */
        var hit = window.GhLink ? window.GhLink.parse(text) : null;
        if (hit) { openHit(hit); return; }
        runSearch(text, keepFocus);
      }

      function runSearch(text, keepFocus) {
        var h = window.Store.getJSON('gh_search_hist', []);
        h = [text].concat(h.filter(function (x) { return x !== text; })).slice(0, 12);
        window.Store.setJSON('gh_search_hist', h);
        var box = sres(); if (!box) return;
        box.innerHTML = UI.skeleton(4);
        syncToolbar();
        syncNotes();
        var eq = composeQuery(text, f);
        delete SEARCH_STATE[cacheKey(type, eq, f.sort)];   // 换关键词：旧结果作废
        loadPage(text, 1, keepFocus);
      }

      /** 拉第 page 页。第 1 页覆盖，后面几页追加 */
      function loadPage(text, page, keepFocus) {
        var eq = composeQuery(text, f);
        var k = cacheKey(type, eq, f.sort);
        var st = SEARCH_STATE[k] ||
          (SEARCH_STATE[k] = { items: [], total: 0, page: 0, done: false, loading: false });
        if (st.loading) return;
        // 已经拿到过这一页就别再打一次接口（切页签回来时以前会重复请求）
        if (page <= 1 && st.items.length && st.page >= 1) {
          var box0 = sres();
          if (box0) {
            box0.innerHTML = renderResults(type, st, text, f);
            window.bindHashLinks(box0); bindRepoCards(box0); bindMore(box0);
            touchTran(box0);          // 这一整块是刚重画出来的
          }
          return;
        }
        st.loading = true;
        var ep = (SEARCH_TABS.filter(function (t) { return t.key === type; })[0] || SEARCH_TABS[0]).ep;
        // sort / order 只在支持的搜索类型上传；不传等于「最佳匹配」
        var so = parseSort(f.sort);
        // 本次请求的标识：回来时若已换词/换筛选，直接丢弃，别覆盖新内容
        var ticket = (loadSeq = loadSeq + 1);
        var params = {
          q: eq, per_page: SEARCH_PER_PAGE, page: page,
          sort: so.sort || undefined,
          order: so.order || undefined
        };
        /* ── 纯数字关键词：走「ID 专用通道」，完全不碰 /search/users ──────
         *
         * 用户要的是「所有 ID 都能搜到」，不是碰运气查到一两个。实测结论：
         *   GET /user/:id 是 GitHub 按数据库 ID 取账号的通用端点，对
         *   User / Organization / Bot 全部有效（1→mojombo、2→defunkt、
         *   9919→github 组织、1342004→google 组织、49699333→dependabot[bot]、
         *   97970081→2110252057 纯数字 login ……），不存在才 404。
         *   代码里从没有任何 ID 白名单。
         *
         * 之前「一两个能查到」的真正原因不是端点挑 ID，而是：
         *  · 纯数字仍先发 /search/users（恒 0 条，且搜索接口 10~30 次/分钟
         *    限流，连查几个 ID 就 403）；
         *  · 反查被当成「可选补充」，还绑了 8 秒硬超时。
         *
         * 现在纯数字**直接**并发走两条核心 API（不是搜索接口，限额 5000/h）：
         *   GET /user/:id   —— 按 ID 精确反查（覆盖所有存在的账号）
         *   GET /users/:num —— 按「纯数字 login」取（如 2110252057）
         * 两条各自 settle、各自带 15 秒兜底，谁先命中就先渲染；两条都落空
         * 才给明确的「没有找到这个 ID 或用户名」。任意多个 ID 连续换着搜
         * 都不会再被搜索限流拖住。
         * ────────────────────────────────────────────────────────────── */
        var numericId = (type === 'users' && page <= 1 && /^\d{1,20}$/.test(eq)) ? eq : '';
        if (numericId) {
          var enc = encodeURIComponent(numericId);
          var hits = [], left = 2, allDone = false;
          st.loading = true; st.page = 1; st.done = true;
          st.items = []; st.total = 0;

          var paintId = function () {
            if (ticket !== loadSeq || myRender !== renderSeq) return;
            var box = sres(); if (!box) return;
            if (hits.length) {
              var seen = Object.create(null);
              st.items = hits.filter(function (u) {
                if (!u || !u.login || seen[u.login]) return false;
                seen[u.login] = 1; return true;
              }).map(function (u) { return slimItems('users', [u])[0]; });
              st.total = st.items.length;
              st.loading = false;
              box.innerHTML = renderResults('users', st, text, f);
            } else if (allDone) {
              st.loading = false;
              box.innerHTML = UI.empty('search',
                window.I18n.t('没有找到这个 ID 或用户名'),
                window.I18n.t('GitHub 上不存在这个数字 ID，也没有同名纯数字用户名；也可能是网络超时，重试即可'));
            } else {
              box.innerHTML = UI.empty('search', window.I18n.t('正在按 ID 查找…'),
                window.I18n.t('任意 GitHub 账号 ID 都能精确反查'));
            }
            if (keepFocus && UI.$('#q', host) !== document.activeElement) {
              try { UI.$('#q', host).focus(); } catch (e) {
     }
            }
            window.bindHashLinks(box); bindRepoCards(box); bindMore(box); touchTran(box);
          };
          var settle = function (u) {
            if (u && u.login) hits.push(u);
            left--;
            if (left <= 0) allDone = true;
            /* 命中立刻出结果（含第二路追加）；全部落空才把「正在查找」
               收成最终态。已有结果时不再为了收尾重绘一次，避免闪烁与
               翻译被重复触发。 */
            if (u || (allDone && !hits.length)) paintId();
          };
          var guarded = function (path) {
            var p;
            try {
              p = window.API.get(path, null, { noLog: true, dedupe: false })
                .then(function (x) { return (x && x.data && x.data.login) ? x.data : null; })
                .catch(function () { return null; });
            } catch (e) {
     p = Promise.resolve(null); }
            /* 单独兜底：原生桥异常时要等 30 秒才回调，这里 15 秒就收场，
               且因为不阻塞主渲染，界面只是停在「正在查找」，不会卡死 */
            Promise.race([p, new Promise(function (resolve) {
              setTimeout(function () { resolve(null); }, 15000);
            })]).then(settle, function () { settle(null); });
          };
          guarded('/user/' + enc);      // 按 ID（所有 User / Organization / Bot）
          guarded('/users/' + enc);     // 按纯数字 login
          paintId();                    // 立刻给反馈，不等网络
          return;                       // 不再发 /search/users
        }

        /* 非纯数字：照旧走搜索接口 */
        window.API.get(ep, params).then(function (r) {
          if (ticket !== loadSeq) return;   // 过期结果：丢掉
          st.loading = false;
          var d = r.data || {};
          /* 只留下画这一页要用到的字段。一条完整的 GitHub 结果平均 5456 字节
           * （仓库对象 83 个顶层字段），而这页用到的不到十个 —— 剩下的全是被
           * SEARCH_STATE 一直攥着不许回收的死重量。 */
          var items = slimItems(type, d.items || []);
          touchSearchState(k);
          st.items = page <= 1 ? items : st.items.concat(items);
          if (d.total_count !== undefined) st.total = d.total_count;
          st.page = page;
          // 到底了：这一页没装满，或者已经到 GitHub 的 1000 条上限
          st.done = items.length < SEARCH_PER_PAGE || st.items.length >= searchCap(st.total);
          var box = sres();
          if (!box) return;
          // 页面已经被换走了（点了别的页签、跳去了详情页）：这次结果作废，别覆盖新内容
          if (myRender !== renderSeq) return;
          box.innerHTML = renderResults(type, st, text, f);
          if (keepFocus && UI.$('#q', host) !== document.activeElement) {
            try { UI.$('#q', host).focus(); } catch (e) {
     }
          }
          // bindEvents/绑卡片都要落在 #sres 这个容器上（它们接受容器元素、
          // 内部再查子节点），三处写一致。
          window.bindHashLinks(box);
          bindRepoCards(box);
          bindMore(box);
          /* 结果刚落地：通知翻译。这里不走 Router（没有 pushState、
           * 没有 hashchange），翻译那边收不到任何「页面换了」的信号，
           * 只能靠 MutationObserver 的兜底链去发现 —— 实测那一拍就要
           * 900ms，还叠在 GitHub 往返后面。先还原缓存、再补新段。 */
          touchTran(box);
        }).catch(function (e) {
          if (ticket !== loadSeq) return;
          st.loading = false;
          var box = sres(); if (!box) return;
          box.innerHTML = e.status === 422 ? UI.empty('alert', window.I18n.t("搜索语法有误"), e.message ||
            window.I18n.t("筛选条件和关键词可能冲突，试试「清除筛选」"))
            : e.status === 403 ? UI.empty('clock', window.I18n.t("搜索过于频繁"), window.I18n.t("请稍后再试，或登录以提升配额"))
              : UI.errorBox(e);
        });
      }

      /** 「加载更多」按钮：翻下一页并追加结果 */
      function bindMore(box) {
        var btn = box && UI.$('#more', box);
        if (!btn) return;
        btn.onclick = function () {
          var text = (UI.$('#q', host) || {}).value || '';
          text = text.trim();
          var st = SEARCH_STATE[cacheKey(type, composeQuery(text, f), f.sort)];
          btn.disabled = true;
          btn.textContent = window.I18n.t('加载中…');
          loadPage(text, (st ? st.page : 0) + 1, false);
        };
      }
    }
  };

  /* ---------------- 排序 / 筛选 条 ---------------- */

  /** 缓存键：类型 + 真实查询串 + 排序（三者任一变化都是另一份结果） */
  function cacheKey(type, effQ, sort) { return type + '::' + effQ + '::' + (sort || ''); }

  /** 排序中文名 */
  function sortLabel(type, key) {
    var list = sortOptionsFor(type);
    if (!list) return '';
    var it = list.filter(function (x) { return x.key === (key || ''); })[0];
    return it ? it.label : '';
  }

  /** 拼搜索页的 query string（保留筛选与排序） */
  function navQs(q, type, f) {
    var o = { q: q, type: type };
    // 排序无条件带上：不写的话地址栏里没有 sort，「最佳匹配」在 UI 上分不出来，
    // 切页签、点历史、刷新之后排序状态也会丢。
    o.sort = f.sort || '';
    if (f.lang) o.f_lang = f.lang;
    if (f.stars) o.f_stars = f.stars;
    if (f.forks) o.f_forks = f.forks;
    if (f.pushed) o.f_pushed = f.pushed;
    if (f.license) o.f_license = f.license;
    if (f.archived) o.f_archived = f.archived;
    if (descMaxValue(f) >= 0) o.f_desc_max = String(descMaxValue(f));
    return window.qs(o);
  }

  /** 绑定排序菜单与筛选面板 */
  function bindSearchFilters(host, q, type, f, input) {
    var fs = UI.$('#f-sort', host);
    if (fs) fs.onclick = function () {
      var list = sortOptionsFor(type) || [];
      UI.menu(window.I18n.t('排序方式'), list.map(function (x) {
        return { icon: x.key === (f.sort || '') ? 'check' : 'filter', label: x.label, key: x.key };
      })).then(function (k) {
        if (k === null) return;
        var nf = Object.assign({}, f, { sort: k });
        window.Router.go('/search?' + navQs(input.value.trim(), type, nf));
      });
    };

    var fo = UI.$('#f-open', host);
    if (fo) fo.onclick = function () { openFilterSheet(q, type, f, input.value.trim()); };

    var fr = UI.$('#f-reset', host);
    if (fr) fr.onclick = function () {
      /* 清除筛选要连「简介字符数上限」一起清 —— 它是记住的设置项，
         不一起清会出现「点了清除，结果还是被筛着」。 */
      if (type === 'repositories') rememberDescMax('');
      window.Router.go('/search?' + navQs(input.value.trim(), type, { sort: f.sort }));
    };
  }

  /**
   * 筛选面板。
   * 用底部弹层而不是官网那种浮层 —— 手机上浮层太窄，弹层能放更多条件且更好点。
   */
  function openFilterSheet(q, type, f, text) {
    var root = document.getElementById('sheet-root');
    var draft = Object.assign({}, f);

    function chipRow(id, label, items, cur) {
      return '<div class="ffield"><label>' + label + '</label><div class="chips" id="' + id + '">' +
        '<span class="chip' + (!cur ? ' active' : '') + '" data-v="">' + window.I18n.t('不限') + '</span>' +
        items.map(function (x) {
          return '<span class="chip' + (x.key === cur ? ' active' : '') + '" data-v="' + U.esc(x.key) + '">' +
            U.esc(window.I18n.t(x.label)) + '</span>';
        }).join('') + '</div></div>';
    }

    /* 简介字符数上限排在最前：它是这一排条件里的「首要条件」——
       服务端那几条只是把结果范围收窄，这一条是结果取回来后的第一道闸。
       数字框在标题右侧，和「活动筛选 / 下载设置」的排法一致。 */
    var descRow = '<div class="list" style="margin:0 0 10px">' + UI.settingRow({
      title: window.I18n.t("简介字符数上限"),
      desc: window.I18n.t("只保留简介不超过这个字数的仓库；留空＝不限。这个上限会记住，下次搜索仍然生效"),
      attrs: 'style="cursor:default"',
      control: UI.numBox({
        id: 'g-desc',
        value: draft.descMax,
        unit: window.I18n.t("字符"),
        attrs: 'min="0" max="' + DESC_MAX_CAP + '" placeholder="' + window.I18n.t("不限") + '"'
      })
    }) + '</div>';

    var body =
      // 只看仓库类才给星级/Fork/语言/许可证 —— 搜用户时这些毫无意义
      (type === 'repositories' ?
        descRow +
        chipRow('g-lang', window.I18n.t("语言"), TOP_LANGS.map(function (l) { return { key: l, label: l }; }), draft.lang) +
        chipRow('g-stars', window.I18n.t('Star 数'), STAR_RANGES, draft.stars) +
        chipRow('g-forks', window.I18n.t("Fork 数"), FORK_RANGES, draft.forks) +
        chipRow('g-pushed', window.I18n.t("更新时间"), PUSH_RANGES, draft.pushed) +
        chipRow('g-license', window.I18n.t("许可证"), LICENSE_OPTIONS, draft.license) +
        chipRow('g-arch', window.I18n.t('归档状态'), [{ key: 'exclude', label: window.I18n.t('排除已归档') }, { key: 'only', label: window.I18n.t('只看已归档') }], draft.archived)
        :
        chipRow('g-arch', window.I18n.t('归档状态'), [{ key: 'exclude', label: window.I18n.t('排除已归档') }, { key: 'only', label: window.I18n.t('只看已归档') }], draft.archived)
      ) +
      '<div class="fnote" id="g-preview"></div>';

    function paintPreview() {
      var el = root.querySelector('#g-preview');
      if (!el) return;
      var eq = composeQuery(text, draft);
      var cap = descMaxValue(draft);
      el.innerHTML = window.I18n.t('将搜索：') + '<span class="mono">' + U.esc(eq || window.I18n.t('（空）')) + '</span>' +
        (cap >= 0
          ? '<div class="muted" style="margin-top:6px">' +
            window.I18n.t("另有本地条件：简介不超过 ") + cap + window.I18n.t(" 字符（GitHub 没有这个限定符，结果取回后再筛）") +
            '</div>'
          : '');
    }

    UI.sheet({
      title: window.I18n.t("筛选条件"),
      body: body,
      foot: UI.sheetFoot({ ok: window.I18n.t('应用') }),
      onMount: function (b, close) {
        [['g-lang', 'lang'], ['g-stars', 'stars'], ['g-forks', 'forks'],
        ['g-pushed', 'pushed'], ['g-license', 'license'], ['g-arch', 'archived']].forEach(function (pair) {
          var row = root.querySelector('#' + pair[0]);
          if (!row) return;
          UI.$$('.chip', row).forEach(function (c) {
            c.onclick = function () {
              var v = c.getAttribute('data-v');
              draft[pair[1]] = v;
              UI.$$('.chip', row).forEach(function (x) { x.classList.remove('active'); });
              c.classList.add('active');
              paintPreview();
            };
          });
        });
        /* 简介字符数上限：输入即生效（预览跟着变），失焦时夹到 0～1000 并回写框里。
           留空是合法状态 —— 表示「不限」，别把空值当成 0。 */
        var dIn = root.querySelector('#g-desc');
        if (dIn) {
          dIn.oninput = function () {
            var v = String(dIn.value || '').replace(/[^0-9]/g, '');
            if (v !== dIn.value) dIn.value = v;
            draft.descMax = v;
            paintPreview();
          };
          dIn.onchange = function () {
            var raw = String(dIn.value || '').trim();
            if (!raw) { draft.descMax = ''; dIn.value = ''; paintPreview(); return; }
            var n = parseInt(raw, 10);
            if (!isFinite(n)) n = 0;
            if (n < 0) n = 0;
            if (n > DESC_MAX_CAP) n = DESC_MAX_CAP;
            dIn.value = String(n);
            draft.descMax = String(n);
            paintPreview();
          };
        }
        paintPreview();
        root.querySelector('[data-yes]').onclick = function () {
          close();
          /* 「应用」＝把这个上限当设置存下来：下次不带 f_desc_max 的搜索照样按它筛 */
          rememberDescMax(type === 'repositories' ? (descMaxValue(draft) >= 0 ? String(descMaxValue(draft)) : '') : rememberedDescMax());
          window.Router.go('/search?' + navQs(text, type, draft));
        };
        root.querySelector('[data-no]').onclick = function () { close(); };
      }
    });
  }

  function renderHistory(hist) {
    if (!hist.length) return UI.empty('search', window.I18n.t("搜索 GitHub"), window.I18n.t("支持仓库、用户、议题、代码与提交，可使用 language:、stars:> 等限定符"));
    return '<div class="section-title">' + window.icon('history', 14) + window.I18n.t(' 历史记录 <button id="clrh" class="btn sm" style="margin-left:auto">清空</button></div>') +
      '<div class="list">' + hist.map(function (h) {
        return '<button class="hist-row" data-q="' + U.esc(h) + '">' + window.icon('history', 15) + '<span class="grow">' + U.esc(h) + '</span>' + window.icon('chevron-right', 14) + '</button>';
      }).join('') + '</div>';
  }

  /* 绑定历史记录区：清空按钮 + 历史词条点击回填。
     type 要跟着一起走：历史里存的是纯关键词，以前跳的是 /search?q=…（不带 type），
     于是在「用户」页签下点一条历史，页面会掉回默认的「仓库」页签 ——
     看着像「点历史就把我切回去了」。 */
  function bindHistory(host, input, type) {
    var clr = UI.$('#clrh', host);
    if (clr) clr.onclick = function () {
      UI.confirm(window.I18n.t("清空搜索历史"), window.I18n.t("将删除全部本地搜索记录，确定继续？"), window.I18n.t('清空')).then(function (ok) {
        if (!ok) return;
        window.Store.setJSON('gh_search_hist', []);
        var box = UI.$('#sres', host);
        if (box) box.innerHTML = renderHistory([]);
        UI.toast(window.I18n.t("已清空搜索历史"));
      });
    };
    UI.$$('.hist-row', host).forEach(function (r) {
      r.onclick = function () {
        var v = r.getAttribute('data-q') || '';
        input.value = v;
        // 同步地址栏并重新渲染，使历史区切换为结果区；类型跟着当前页签
        window.Router.go('/search?' + window.qs({ q: v, type: type || 'repositories' }));
      };
    });
  }

  /** 只画列表本体，表头与「加载更多」交给 renderResults */
  function renderItems(type, items) {
    if (type === 'users') {
      return '<div class="list">' + items.map(function (u) {
        var kind = u.type === 'Organization' ? window.I18n.t('组织')
          : u.type === 'Bot' ? window.I18n.t('机器人') : window.I18n.t('用户');
        return '<button class="list-row" data-go="/' + U.esc(u.login) + '">' + UI.avatar(u.login, u.avatar_url, 40) +
          '<span class="row-main"><span class="row-title">' + U.esc(u.login) + '</span>' +
          '<span class="row-desc">' + U.esc(kind) +
          (u.id ? ' · #' + U.esc(String(u.id)) : '') + '</span></span></button>';
      }).join('') + '</div>';
    }
    if (type === 'topics') {
      return '<div class="list">' + items.map(function (t) {
        return '<button class="list-row" data-go="/search?q=' + encodeURIComponent('topic:' + t.name) + '&type=repositories">' +
          '<span class="row-main"><span class="row-title">' + U.esc(t.display_name || t.name) + '</span>' +
          '<span class="row-desc">' + U.esc(t.short_description || '') + '</span></span></button>';
      }).join('') + '</div>';
    }
    if (type === 'code') {
      return '<div class="list">' + items.map(function (c) {
        return '<button class="list-row" data-go="/' + U.esc(c.repository.full_name) + '/blob/' + U.esc(c.repository.default_branch || 'HEAD') + '/' + U.esc(c.path) + '">' +
          '<span class="row-main"><span class="row-title mono tiny">' + U.esc(c.repository.full_name) + '</span>' +
          '<span class="row-desc mono">' + U.esc(c.name) + '</span></span></button>';
      }).join('') + '</div>';
    }
    if (type === 'commits') {
      return '<div class="list">' + items.map(function (c) {
        return '<button class="list-row" data-go="/' + U.esc(c.repository ? c.repository.full_name : '') + '/commit/' + U.esc(c.sha) + '">' +
          '<span class="row-main"><span class="row-title">' + U.esc((c.commit.message || '').split('\n')[0]) + '</span>' +
          '<span class="row-desc">' + U.esc(c.repository ? c.repository.full_name : '') + ' · ' + U.esc(c.commit.author ? c.commit.author.name : '') + '</span></button>';
      }).join('') + '</div>';
    }
    if (type === 'issues') {
      return '<div class="list">' + items.map(function (i) {
        var repo = (i.repository_url || '').replace('https://api.github.com/repos/', '');
        return '<button class="list-row" data-go="/' + U.esc(repo) + '/issues/' + i.number + '">' +
          '<span style="color:var(--success);margin-top:2px">' + window.icon(i.pull_request ? 'git-pull-request' : (i.state === 'closed' ? 'issue-closed' : 'issue-opened'), 16) + '</span>' +
          '<span class="row-main"><span class="row-title">' + U.esc(i.title) + '</span>' +
          '<span class="row-desc">' + U.esc(repo) + ' #' + i.number + ' · ' + U.timeAgo(i.created_at) + '</span>' +
          (i.comments ? '<span class="row-meta"><span>' + window.icon('comment', 12) + i.comments + '</span></span>' : '') + '</span></button>';
      }).join('') + '</div>';
    }
    return '<div class="list">' + items.map(function (r) { return repoRow(r); }).join('') + '</div>';
  }

  function renderResults(type, st, q, f) {
    var items = st.items || [];
    if (!items.length) {
      /* 在「仓库 / 议题」等页签敲一串纯数字，多半是用户 ID —— 给个明确引导，
         别让人对着「没有结果」猜。用户页签本身已走 /user/:id 精确反查。 */
      var hint = (type !== 'users' && /^\d{1,20}$/.test(String(q || '').trim()))
        ? window.I18n.t('这串数字像用户 ID，切到「用户」页签试试')
        : window.I18n.t('换个关键词试试');
      return UI.empty('search', window.I18n.t("没有结果"), hint);
    }
    var total = st.total;
    var more = '';
    if (!st.done) {
      more = window.I18n.t('<div class="load-more"><button class="btn" id="more">加载更多</button></div>');
    } else if (items.length >= 1000) {
      more = window.I18n.t('<div class="load-more"><span class="done">GitHub 搜索最多返回 1000 条，换个更精确的关键词试试</span></div>');
    }
    /* 首要条件：先按「简介字符数上限」把这一页过一遍，过不了的直接不进列表。
       服务端不认识这个条件，所以下面「共 N 条」仍是 GitHub 的口径，
       被滤掉多少要单独说出来，否则用户会以为结果丢了。 */
    var res = applyDescMax(type, items, f);
    var shown = res.items;
    if (!shown.length) {
      return '<div class="load-more"><span class="done">' +
        window.I18n.t("已加载的 ") + items.length +
        window.I18n.t(" 条简介都超过 ") + res.cap +
        window.I18n.t(" 字符，已被「简介字符数上限」滤掉") +
        (st.done ? window.I18n.t("；换个关键词或放宽上限")
                 : window.I18n.t("；点下面继续往后找")) +
        '</span></div>' + more;
    }
    var head = '';
    if (total) {
      head = '<div class="section-title">' + window.I18n.t('共 ') + U.num(total) + window.I18n.t(' 条结果') +
        (res.cut
          ? window.I18n.t("（已加载 ") + items.length + window.I18n.t(" 条，其中 ") +
            shown.length + window.I18n.t(" 条符合简介上限）")
          : (items.length < searchCap(total) ? window.I18n.t("（已加载 ") + items.length + window.I18n.t(" 条）") : '')) +
        '</div>';
    }
    return head + renderItems(type, shown) + more;
  }

  /** 仓库行（多处复用） */
  /**
   * 仓库行。
   * extra 可选：追加在「描述下方」的一行附加内容（Star 时间、收藏按钮等），
   * 由调用方拼好 HTML 传入 —— 避免为某个列表复制一份整行模板。
   */
  /**
   * 一行仓库。
   *
   * extra 会被塞进 row-main 里当**新的一行**（.row-meta 是块级），
   * 所以只适合放「一整条补充说明」这类内容。
   *
   * 只想往已有的那行 meta 里加一项、或者在行尾放个按钮，用 opt：
   *   opt.meta —— 插进主 meta 行（与语言 / 星数 / 时间同排，排不下自动折行）
   *   opt.side —— 放进行尾操作区（垂直居中，不占整行）
   *
   * 「我的 Star」的收藏按钮就走 side：早先它走 extra，等于每行下面再挂一条，
   * 列表里每一条都多出一行，看着特别突兀。
   */
  /**
   * 仓库「最近有动静」的时间：pushed_at 与 updated_at 取较新者。
   *
   * GitHub 这两个字段各管一半：
   *   pushed_at  —— 最后一次 git push（推代码才变）
   *   updated_at —— 元数据变更（被 Star / 取消 Star / 改描述 / 改设置 / 建 Release）
   * 只取其中一个都会漏掉另一半动作，所以取 max 并同时用于排序和显示。
   */
  function repoActivity(r) {
    if (!r) return '';
    var p = r.pushed_at ? Date.parse(r.pushed_at) : 0;
    var u = r.updated_at ? Date.parse(r.updated_at) : 0;
    if (!isFinite(p)) p = 0;
    if (!isFinite(u)) u = 0;
    return u > p ? (r.updated_at || r.pushed_at || '')
                 : (r.pushed_at || r.updated_at || '');
  }
  window.repoActivity = repoActivity;

  function repoRow(r, extra, opt) {
    /* ⚠️ 这一行是踩过的坑，别删：
       `items.map(function (r) { return repoRow(r); })` 看着没传参数，其实 map 会送三个 —— 元素、下标、数组。
       下标就落到了 extra 上：第 1 条下标 0（假值，看不出来），第 2 条开始
       下标 1、2、3 被当成「额外一行」渲染成了裸数字挂在条目下面。
       所以这里只认字符串，传什么都好，别再让下标混进来。 */
    if (typeof extra !== 'string') extra = '';
    opt = opt || {};
    return '<button class="list-row" data-go="/' + U.esc(r.full_name) + '">' +
      '<span class="row-main">' +
      '<span class="row-title">' + U.esc(r.full_name) +
      (r.private ? ' <span class="chip" style="padding:0 6px">' + window.I18n.t('私有') + '</span>' : '') +
      /* fork 来的仓库标一下，否则跟自己建的混在一起分不清 */
      (r.fork ? ' <span class="chip" style="padding:0 6px">Fork</span>' : '') +
      '</span>' +
      /* repo-blurb：给翻译模块认的「仓库简介」标记。
               探索页 / 搜索结果 / 星标列表都是这一行，加了这个类，
               translate.js 就知道这行属于正文，可以被翻成中文。 */
              (r.description ? '<span class="row-desc repo-blurb">' + U.esc(r.description) + '</span>' : '') +
      '<span class="row-meta">' +
      (r.language ? '<span><i style="width:8px;height:8px;border-radius:50%;background:' + U.langColor(r.language) + ';display:inline-block"></i>' + U.esc(r.language) + '</span>' : '') +
      '<span>' + window.icon('star', 12) + U.num(r.stargazers_count) + '</span>' +
      '<span>' + window.icon('repo-forked', 12) + U.num(r.forks_count) + '</span>' +
      /* opt.time：排序用的那个时间。传了就显示它，不传才退回 updated_at。
         列表按 A 排、卡片上写 B，是最容易被当成「排序坏了」的一件事 ——
         调这个字段的调用方必须保证「显示的那串 = 排序用的那串」。 */
      (opt.time ? '<span>' + U.timeAgo(opt.time) + '</span>'
        : (r.updated_at ? '<span>' + U.timeAgo(r.updated_at) + '</span>' : '')) +
      (opt.meta || '') +
      '</span>' +
      (extra ? '<span class="row-meta">' + extra + '</span>' : '') +
      '</span>' +
      (opt.side ? '<span class="row-side">' + opt.side + '</span>' : '') +
      '</button>';
  }
  window.repoRow = repoRow;

  function bindRepoCards(root) {
    // 空实现：data-go 由 app.js 全局事件委托处理
    // 保留函数以兼容现有调用点
    void root;
  }
  window.bindRepoCards = bindRepoCards;

  /* ================= 探索 ================= */

  /* 三档取数口径。
   *
   * ⚠️ 这一块以前是**抓 github.com/trending 网页**再解析 HTML 的。
   * 那条路已经废掉了，原因有两条：
   *   1) 官方 trending 没有公开 API，只能抓页面，HTML 结构一改就整片解析为空；
   *   2) 抓不到时退回「按 star 总量排」的兜底榜，而 star 总量是累积量，
   *      头部几个月不动，用户体感就是「永远这几条」。
   *
   * 现在改成用搜索接口自己造榜，两个硬条件保证「优质」：
   *   ① 星数区间 —— 体量够（stars:下限..上限）
   *   ② 近期有推送 —— 还在维护（pushed:>某日期）
   * 三档的星数区间互不重叠，所以今日/本周/本月是三批不同的仓库。
   *
   * 顺带说明：这仍不是官方 Trending 的「窗口内星增量」口径 ——
   * 那个数据 GitHub 没开放。这里给的是「星够多 + 近期还在更新」。 */
  var EXPLORE_SPEC = {
    daily:   { pushDays: 3,  minStar: 1000,  maxStar: 10000, maxPage: 10 },
    weekly:  { pushDays: 7,  minStar: 10000, maxStar: 50000, maxPage: 10 },
    monthly: { pushDays: 21, minStar: 50000, maxStar: 0,     maxPage: 4 }
  };

  var EXPLORE_PICK = 20;   // 每屏展示条数

  /* 星数区间三档互斥，实测三份名单两两重叠 0/100：
     今日 1 千~1 万、本周 1 万~5 万、本月 5 万以上。
     区间不撞车，才不会切来切去还是同一批名字。
     maxPage 按各档实际命中量定（本月只有约 380 条，翻到第 5 页就是空的，
     所以上限设 4 —— 否则随机落到空页，「本月」反而翻不出东西）。 */

  /** 星数区间 → 搜索语法。
   *
   * ⚠️ 别漏了 >= ：`stars:10000` 在 GitHub 搜索里是「**恰好** 1 万星」，
   * 不是「1 万以上」，实测命中 0 条，整个「本月」榜会直接白。
   * 只有带上界的 `a..b` 才是区间；没有上界必须写成 `stars:>=a`。 */
  function exploreStarRange(minStar, maxStar) {
    return maxStar ? ('stars:' + minStar + '..' + maxStar) : ('stars:>=' + minStar);
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function ymd(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /** 本档「这一期」的标识 + 距离下一期还有多少毫秒。
   *
   * 榜单一期一换，换期的时刻就是用户要的那三个节点：
   *   今日 → 过了当天半夜 12 点（即次日 00:00）换
   *   本周 → 过了星期天半夜 12 点（即周一 00:00）换
   *   本月 → 过了当月最后一天半夜 12 点（即次月 1 号 00:00）换
   *
   * ⚠️ 月份天数不用自己判：`new Date(y, m + 1, 1)` 会自动落到次月 1 号，
   * 28 / 29 / 30 / 31 天都对 —— 手写「30 天还是 31 天」迟早踩 2 月。
   *
   * ⚠️ 另一点容易漏：既然榜单要「一期一换」，那查询里的 since 日期
   * 也必须跟着期走，不能按「今天往前推 N 天」算 —— 那样 weekly 档
   * 每天都变一个日期，URL 天天不同，上一期的缓存全作废，等于没缓存。
   * 所以 since 以「本期起点」为基准往前推 pushDays 天，期内恒定。
   */
  function explorePeriod(range) {
    var now = new Date();
    var y = now.getFullYear(), m = now.getMonth(), d = now.getDate(), w = now.getDay();
    var start, next, key;

    if (range === 'weekly') {
      /* getDay(): 0=周日 … 6=周六。以周一为一周之始 ——
         「过了星期天半夜 12 点」正好就是周一 00:00 这个交界。 */
      var back = (w === 0 ? 6 : w - 1);
      start = new Date(y, m, d - back, 0, 0, 0, 0);
      next = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7, 0, 0, 0, 0);
      key = 'W' + ymd(start);
    } else if (range === 'monthly') {
      start = new Date(y, m, 1, 0, 0, 0, 0);
      next = new Date(y, m + 1, 1, 0, 0, 0, 0);
      key = 'M' + y + '-' + pad2(m + 1);
    } else {
      start = new Date(y, m, d, 0, 0, 0, 0);
      next = new Date(y, m, d + 1, 0, 0, 0, 0);
      key = 'D' + ymd(start);
    }

    var since = new Date(start.getFullYear(), start.getMonth(),
                         start.getDate() - (EXPLORE_SPEC[range].pushDays || 3), 12, 0, 0, 0);
    return {
      key: key,
      since: ymd(since),
      expire: Math.max(next.getTime() - now.getTime(), 1000)
    };
  }

  /** 字符串 → 32 位整数（djb2 变体）。同一期的 key 必然算出同一个种子，
     所以期内每次打开拿到的是同一批仓库，不会刷新一次换一批。 */
  function exploreSeed(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h >>> 0;
  }

  /** 用固定种子洗牌（线性同余）。不能用 Math.random：
     那会让同一期内每次打开顺序都不一样，「一期一换」就没了。 */
  function exploreShuffle(a, seed) {
    var s = seed >>> 0;
    function rnd() {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    }
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rnd() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* ================= 探索：发现 + 活动 ================= */
  /*
    对齐 GitHub 官方 App 的探索页结构：上面「发现」（热门仓库一个入口），
    下面「活动」信息流，分类可以自己开关。

    活动这块要说明数据从哪来 —— 官方 App 用的是内部 feed 接口，公开 REST 没有
    对应端点，所以每一类都用能拿到的真数据拼：

      公告    github.blog/changelog 的 RSS（原生 HTTP 取，WebView 不吃跨域）
      发行版  你 Star 过的最近几个仓库的最新 release
      星标    你关注的人 star 了什么（received_events 里的 WatchEvent）
      仓库    关注的人新建 / fork / 公开了仓库（CreateEvent / ForkEvent / PublicEvent）
      关注    关注的人关注了谁（FollowEvent）
      建议    按你 Star 过的仓库里最常见的语言推 3 个热门仓库

    每一类都是「取不到就空着」，绝不编数据；分类开关存在本机，下次进来还是那几类。
  */
  var EXPLORE_CATS = [
    { key: 'announce', label: '公告' },
    { key: 'release', label: '发行版' },
    { key: 'star', label: '星标' },
    { key: 'repo', label: '仓库' },
    { key: 'follow', label: '关注' },
    { key: 'suggest', label: '建议' }
  ];

  var CAT_KEY = 'explore_cats';

  function exploreCats() {
    var on = {};
    var saved = null;
    try { saved = window.Store.getJSON(CAT_KEY, null); } catch (e) { }
    if (!Array.isArray(saved) || !saved.length) {
      EXPLORE_CATS.forEach(function (c) { on[c.key] = true; });
      return on;
    }
    EXPLORE_CATS.forEach(function (c) { on[c.key] = saved.indexOf(c.key) >= 0; });
    return on;
  }

  function saveCats(on) {
    var arr = EXPLORE_CATS.filter(function (c) { return on[c.key]; }).map(function (c) { return c.key; });
    try { window.Store.setJSON(CAT_KEY, arr); } catch (e) { }
  }

  /** 从 RSS 里抠一个标签的值（CDATA 也要认） */
  function rssTag(xml, tag) {
    var re = new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)</' + tag + '>', 'i');
    var m = re.exec(xml);
    if (!m) return '';
    var v = m[1].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '');
    return v.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
  }

  /**
   * GitHub Changelog（公告）。
   *
   * 这是全应用唯一还要出 GitHub 官方域名、且**不由 api.js 管**的请求：
   * 它拉的是 github.blog 的 RSS，没有配额、没有 ETag 可用（走的是
   * Http.requestRaw 那条裸通道）。以前每次进探索页都真拉一遍几万字节，
   * 失败了还会在活动流里空一行。
   *
   * 现在改成 6 小时长缓存 + 失败静默：
   *   · 缓存里有且未过期 → 直接用，连请求都不发；
   *   · 过期了去拉，成功了替换缓存；
   *   · 拉失败 → 退回上次的缓存（哪怕已过期），没有缓存就当这一分类为空。
   * 公告的内容按天在变，6 小时完全够新，也不影响活动流那条窗口的口径。
   */
  var ANNOUNCE_KEY = 'changelog_feed';
  var ANNOUNCE_TTL = 6 * 60 * 60 * 1000;

  function fetchAnnouncements() {
    var url = 'https://github.blog/changelog/feed/';
    var stored = null;
    try { stored = window.Store ? window.Store.getJSON(ANNOUNCE_KEY, null) : null; } catch (e) {
     }
    if (stored && stored.t && stored.items && Date.now() - stored.t < ANNOUNCE_TTL) {
      return Promise.resolve(stored.items);
    }
    var p;
    if (window.Native && window.Native.has && window.Native.has()) {
      p = window.Native.http('GET', url, null, {});
    } else {
      p = fetch(url).then(function (r) {
        return r.text().then(function (t) { return { status: r.status, body: t }; });
      });
    }
    return p.then(function (res) {
      var xml = (res && (res.body || res.text)) || '';
      /* 拉回来不是 RSS（代理错误页 / 空体）→ 有旧缓存就用旧的，没有就空着 */
      if (!xml || xml.indexOf('<item') < 0) return (stored && stored.items) || [];
      var out = [], re = /<item[^>]*>([\s\S]*?)<\/item>/gi, m;
      var since = Date.now() - winMs();
      while ((m = re.exec(xml)) && out.length < 8) {
        var it = m[1];
        var title = rssTag(it, 'title'), link = rssTag(it, 'link'), date = rssTag(it, 'pubDate');
        if (!title || !link) continue;
        /* 公告同样只留窗口内的：RSS 里会挂着几个月前的条目，
           不筛就会和别的分类口径不一致（别的分类都按同一个窗口筛）。 */
        var ts = Date.parse(date) || 0;
        if (ts && ts < since) continue;
        out.push({
          cat: 'announce', t: ts, key: 'an|' + link,
          html: '<div class="event"><div class="event-ico">' + window.icon('megaphone', 16) + '</div>' +
            '<div class="event-body"><div><a href="#" class="who" data-web="' + U.esc(link) + '">' +
            U.esc(title) + '</a></div>' +
            '<div class="when">' + U.timeAgo(date) + ' · GitHub Changelog</div></div></div>'
        });
      }
      /* 缓存的是已经过完窗口的那几条：6 小时后重新拉时窗口会重新计算，
         差这几小时不影响判断，省下的是一次几万字节的请求。
         改窗口天数时这份缓存会被作废（它是按旧窗口筛完才存的）。 */
      try {
        if (window.Store) window.Store.setJSON(ANNOUNCE_KEY, { t: Date.now(), items: out });
      } catch (e) {
     }
      return out;
    }).catch(function () {
      /* 网络层直接抛（断网、DNS 挂）也不能让整条活动流跟着失败 */
      return (stored && stored.items) || [];
    });
  }

  /** 一条 release 的活动行 */
  function releaseItem(rp, rel) {
    var tag = rel.tag_name || rel.name || '';
    /* 标签本身也是可点的：点仓库名和点标签落到同一个地方（该版本的发布页），
       但只有仓库名可点的时候，手指总是先落在标签上 —— 那就干脆两处都能点。 */
    var tagHtml = '<a href="#/' + U.esc(rp.full_name) + '/releases?tag=' + encodeURIComponent(tag) +
      '" class="mono">' + U.esc(tag) + '</a>';
    /* 仓库名指向**仓库**，标签指向**这个版本**：一行里两处链接各管一件事，
       想进仓库还是想看这个版本的说明，看手指落在哪半边。 */
    /* 第二行是仓库简介（简介为空才退回 release name）。挂 repo-blurb，
       翻译模块才认得这行是正文 —— 活动流里一半的信息量都在这行。 */
    var desc = rp.description ? U.esc(window.MD.excerpt(rp.description, 110))
      : (rel.name && rel.name !== tag ? U.esc(window.MD.excerpt(rel.name, 110)) : '');
    return {
      cat: 'release', repo: rp.full_name,
      t: Date.parse(rel.published_at || rel.created_at) || 0,
      html: '<div class="event"><div class="event-ico">' + window.icon('tag', 16) + '</div>' +
        '<div class="event-body"><div><a href="#/' + U.esc(rp.full_name) + '">' +
        U.esc(rp.full_name) + '</a> ' + window.I18n.t("发布了 ") + tagHtml + '</div>' +
        (desc ? '<div class="muted repo-blurb" style="margin-top:4px">' + desc + '</div>' : '') +
        '<div class="when">' + U.timeAgo(rel.published_at || rel.created_at) + '</div></div></div>'
    };
  }

  /** 活动流：五路数据并行取，合成一条按时间倒序的列表 */
  /* 活动流的时间窗口：默认 **15 天**，可在「活动筛选」面板里改（1～90 天）。
     半年前的 star / 两年前发的版混进「活动」里，读起来就是「刚发生」—— 宁可
     不显示。全部分类共用这一个窗口，取数时按它筛、渲染前 visibleItems() 再兜
     一刀（防止哪个源漏过滤）。

     窗口是**设置项**而不是常量：存 `explore_days`，和「勾哪几类」一样属于用户
     的选择。它还在 App.clearAllData 的保留名单里 —— 清缓存不动它，否则用户刚
     调好的口径会被一次清理打回默认。 */
  var EXPLORE_DAYS_KEY = 'explore_days';
  var EXPLORE_DAYS_DEF = 15;      // 默认窗口：最近 15 天
  var EXPLORE_DAYS_MIN = 1;
  var EXPLORE_DAYS_MAX = 90;

  /** 当前窗口天数：没设过、脏值、越界一律回落到 15 天并夹在 1～90 之间 */
  function exploreDays() {
    var n = 0;
    try { n = parseInt(window.Store.getJSON(EXPLORE_DAYS_KEY, EXPLORE_DAYS_DEF), 10); } catch (e) { n = 0; }
    if (!isFinite(n) || n < EXPLORE_DAYS_MIN) n = EXPLORE_DAYS_DEF;
    if (n > EXPLORE_DAYS_MAX) n = EXPLORE_DAYS_MAX;
    return n;
  }

  function saveExploreDays(n) {
    try { window.Store.setJSON(EXPLORE_DAYS_KEY, n); } catch (e) { }
  }

  /** 当前窗口的毫秒数（每次取数现算，改了设置立刻生效） */
  function winMs() { return exploreDays() * 864e5; }

  /** 「alice star 了你的仓库 lhj3432/x」这类行 */
  function ownActRow(who, verb, full, when, iconName) {
    return '<div class="event"><div class="event-ico">' + window.icon(iconName, 16) + '</div>' +
      '<div class="event-body"><div><a href="#/' + U.esc(who) + '" class="who">' + U.esc(who) + '</a>' +
      window.I18n.t(verb) + '<a href="#/' + U.esc(full) + '">' + U.esc(full) + '</a></div>' +
      '<div class="when">' + U.timeAgo(when) + '</div></div></div>';
  }

  /*
    别人对我的仓库做的事，`received_events` 里**没有** —— 那个接口只推「我关注的人做了什么」。
    所以「星标」和「仓库」两类要各自补一份「我仓库上的动静」：

      · 星标：`/repos/{full}/stargazers` 只有在 Accept 带 `vnd.github.star+json`
        时才返回 `starred_at`（默认 JSON 只有用户对象，没有时间，没法判断新旧）；
      · 复刻：`/repos/{full}/forks?sort=newest` 自带 `created_at`。

    只看**自己名下**最近有推送的 4 个仓库（`affiliation=owner`，把组织和别人的仓库挡掉），
    按仓库维度 15 分钟缓存 —— 这两类本就是「偶尔看一眼」，不值得每分钟都问。
  */
  /* 一次最多扫几个仓库：把所有仓库都扫一遍是「全量」，但全量请求也要有个头。
     仅做上限保护，正常情况下被 updated_at 筛掉的仓库根本不会发请求。 */
  var OWN_REPO_PAGES = 3;      // /user/repos 最多翻 3 页（300 个）
  var OWN_PARALLEL = 4;        // 同时在飞的仓库数

  /** 我的全部仓库（`affiliation=owner`，组织仓库别人 star 与我无关），按 updated 倒序翻页 */
  function fetchMyRepos(since) {
    var out = [], page = 1;
    function step() {
      return window.API.get('/user/repos',
        { sort: 'updated', direction: 'desc', per_page: 100, page: page, affiliation: 'owner' },
        { cache: 600000 }).then(function (r) {
          var arr = (r.data || []).filter(function (x) { return x && x.full_name; });
          out = out.concat(arr);
          var older = arr.every(function (x) {
            return (Date.parse(x.updated_at) || 0) < since && (Date.parse(x.pushed_at) || 0) < since;
          });
          /* 倒序排列，一旦整页都比窗口旧，后面的只会更旧 —— 停。 */
          if (arr.length === 100 && page < OWN_REPO_PAGES && !older) { page++; return step(); }
          return out;
        });
    }
    return step();
  }

  /*
    别人对我的仓库做的事，`received_events` 里**没有** —— 那个接口只推「我关注的人做了什么」。
    所以「星标」「仓库」两类各补一份「我仓库上的动静」，覆盖**我名下的全部仓库**：

      · 星标：`/repos/{full}/stargazers` 只有在 Accept 带 `vnd.github.star+json`
        时才返回 `starred_at`（默认 JSON 只有用户对象，没有时间，判断不了新旧）。
        这个接口固定按 starred_at **升序**，最新的人在最后一页 —— 所以直接按
        `ceil(stargazers_count / 100)` 翻到底，一次请求就能拿到最新的那批。
      · 复刻：`/repos/{full}/forks?sort=newest` 自带 `created_at`。

    全量扫描不等于全量请求：被 star / fork 过的仓库，GitHub 会把它的 `updated_at`
    刷成当时（和「star 后立刻刷新」是同一条实测结论），所以先用 `updated_at` / `pushed_at`
    把窗口内（默认最近 15 天）动过的仓库筛出来，其余一个请求都不发。真的是几百个仓库都在窗口内动过时，
    才按 OWN_PARALLEL 分批发，最多 OWN_REPO_PAGES 页。
  */
  function ownRepoActivity(me, onPartial) {
    var since = Date.now() - winMs();
    return fetchMyRepos(since).then(function (all) {
      var repos = all.filter(function (r) {
        return (Date.parse(r.updated_at) || 0) >= since || (Date.parse(r.pushed_at) || 0) >= since;
      });
      if (!repos.length) return [];
      var out = [], seen = {};
      function add(cat, who, full, when, iconName, verb) {
        var t = Date.parse(when) || 0;
        if (!who || who === me || !t || t < since) return;
        var k = cat + '|' + who + '|' + full;
        if (seen[k]) return;
        seen[k] = 1;
        out.push({ cat: cat, t: t, key: 'own|' + k, html: ownActRow(who, verb, full, when, iconName) });
      }
      function check(rp) {
        var jobs = [], full = rp.full_name;
        var stars = +rp.stargazers_count || 0;
        if (stars > 0) {
          var per = 100, pg = Math.max(1, Math.ceil(stars / per));
          jobs.push(window.API.get('/repos/' + full + '/stargazers',
            { per_page: per, page: pg }, { accept: 'application/vnd.github.star+json', cache: 900000 })
            .then(function (sr) {
              (sr.data || []).forEach(function (x) {
                add('star', x && x.user && x.user.login, full, x && x.starred_at,
                  'star', window.I18n.t(' star 了你的仓库 '));
              });
            }).catch(function () { }));
        }
        if ((+rp.forks_count || 0) > 0) {
          jobs.push(window.API.get('/repos/' + full + '/forks',
            { per_page: 10, sort: 'newest' }, { cache: 900000 })
            .then(function (fr) {
              (fr.data || []).forEach(function (x) {
                add('repo', x && x.owner && x.owner.login, full, x && x.created_at,
                  'repo-forked', window.I18n.t(' fork 了你的仓库 '));
              });
            }).catch(function () { }));
        }
        return Promise.all(jobs);
      }
      var i = 0;
      function run() {
        if (i >= repos.length) return Promise.resolve();
        var batch = repos.slice(i, i + OWN_PARALLEL);
        i += OWN_PARALLEL;
        /* 每扫完一批就交出去一次：流式上屏的关键 —— 仓库多的时候不必等
           全部扫完才看见第一条「谁 star 了你的仓库」。 */
        return Promise.all(batch.map(check)).then(function () {
          if (onPartial && out.length) { try { onPartial(out.slice()); } catch (e) { } }
          return run();
        });
      }
      return run().then(function () { return out; });
    }).catch(function () { return []; });
  }

  /*
    「我 Star 的仓库发了新版本」+「建议」：都基于我的 Star 列表。

    以前这里 `per_page:10`、只取前 6 个仓库、每个仓库 `releases?per_page=1` —— 三个问题：
      1) `/releases` 默认按 created 倒序，per_page=1 拿的是**该仓库最新的那个 release**，
         可能是两年前的，被当成「刚发布」摆上来；
      2) 只看 6 个仓库，Star 得多的用户永远看不到其余的；
      3) Star 列表按 created 排，跟「谁最近发了版」毫无关系。

    现在：Star 列表按 `updated` 倒序翻页（发版会推 tag，仓库的 pushed_at / updated_at 会变新），
    用 `pushed_at` 落在窗口内的仓库去查 release，并**按 published_at 过滤** —— 只留窗口内真发过的。
    `releases?per_page=5` 一次拿最近 5 个，够把窗口内的都取齐；**每个仓库只留最新一条**，免得刷屏。
  */
  var STAR_PAGES = 2;      // Star 列表最多翻 2 页（200 个）
  var REL_CAP = 60;        // 最多查多少个仓库的 release
  var REL_PARALLEL = 4;

  /* 我的 Star 列表（按 updated 倒序翻页）。发版=推 tag，仓库的 pushed_at 会变新，
     所以「谁最近发了版」在倒序列表里天然排前面。两处（发行版 / 建议）共用它，
     API 层还有 10 分钟缓存，第二次调用不会再发请求。 */
  function myStarredPages() {
    var since = Date.now() - winMs(), page = 1, repos = [];
    function step() {
      return window.API.get('/user/starred',
        { per_page: 100, page: page, sort: 'updated', direction: 'desc' }, { cache: 600000 })
        .then(function (r) {
          var arr = ((r.data) || []).map(function (x) { return x.repo || x; })
            .filter(function (x) { return x && x.full_name; });
          repos = repos.concat(arr);
          var older = arr.every(function (x) {
            return (Date.parse(x.pushed_at) || 0) < since && (Date.parse(x.updated_at) || 0) < since;
          });
          if (arr.length === 100 && page < STAR_PAGES && !older) { page++; return step(); }
          return repos;
        });
    }
    return step();
  }

  /* 「我 Star 的仓库发了新版本」。
     以前这里是 `releases?per_page=1` 取每个仓库**最新**的那个 release —— 可能是两年前的，
     被当成「刚发布」；而且只看 Star 列表前 6 个仓库。现在按 published_at 过滤窗口，
     每仓库只留最新一条。 */
  function starredReleases(onPartial) {
    var since = Date.now() - winMs(), out = [], seen = {};
    return myStarredPages().then(function (all) {
      var cand = all.filter(function (x) {
        return (Date.parse(x.pushed_at) || 0) >= since || (Date.parse(x.updated_at) || 0) >= since;
      }).slice(0, REL_CAP);
      function check(rp) {
        return window.API.get('/repos/' + rp.full_name + '/releases',
          { per_page: 5 }, { cache: 1800000 }).then(function (rr) {
          var best = null;
          ((rr.data) || []).forEach(function (rel) {
            var t = Date.parse(rel.published_at || rel.created_at) || 0;
            if (!t || t < since) return;
            if (!best || t > best.t) best = { rel: rel, t: t };
          });
          if (!best) return;
          var k = 'rel|' + rp.full_name;
          if (seen[k]) return;
          seen[k] = 1;
          var item = releaseItem(rp, best.rel);
          item.key = k;
          out.push(item);
          if (onPartial) { try { onPartial(out.slice()); } catch (e) { } }
        }).catch(function () { });
      }
      var i = 0;
      function run() {
        if (i >= cand.length) return Promise.resolve();
        var batch = cand.slice(i, i + REL_PARALLEL);
        i += REL_PARALLEL;
        return Promise.all(batch.map(check)).then(run);
      }
      return run().then(function () { return out; });
    }).catch(function () { return []; });
  }

  /* 「建议」：按我 Star 仓库里出现最多的语言，挑我没 Star 过的高星活跃项目 */
  function starredSuggest() {
    var starSet = {};
    return myStarredPages().then(function (all) {
      var cnt = {};
      all.forEach(function (x) {
        starSet[String(x.full_name).toLowerCase()] = 1;
        if (x.language) cnt[x.language] = (cnt[x.language] || 0) + 1;
      });
      var lang = Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a]; })[0] || '';
      if (!lang) return [];
      /* 「建议」没有时间戳，就用「窗口内有推送」当作同一把尺子：
         推荐一个一年没动过的仓库，和活动流里别的分类不是一个口径。 */
      var d = new Date(Date.now() - winMs()).toISOString().slice(0, 10);
      return window.API.get('/search/repositories', {
        q: 'language:' + lang + ' stars:>2000 pushed:>' + d,
        sort: 'stars', order: 'desc', per_page: 12
      }, { cache: 900000 }).then(function (sr) {
        return ((sr.data && sr.data.items) || [])
          .filter(function (x) { return !starSet[String(x.full_name).toLowerCase()]; })
          .slice(0, 3)
          .map(function (x) {
            return { cat: 'suggest', t: 0, key: 'sg|' + x.full_name, html: window.repoRow(x, '', {}) };
          });
      });
    }).catch(function () { return []; });
  }

  /* 关注的人的动态（一次请求喂四类：星标 / 仓库 / 关注 / 发行版） */
  function feedEvents(me) {
    var since = Date.now() - winMs();
    return window.API.get('/users/' + me + '/received_events', { per_page: 100 }, { cache: 300000 })
      .then(function (r) {
        return ((r.data) || []).map(function (e) {
          var cat = e.type === 'ReleaseEvent' ? 'release'
            : e.type === 'WatchEvent' ? 'star'
              : (e.type === 'CreateEvent' || e.type === 'ForkEvent' || e.type === 'PublicEvent') ? 'repo'
                : e.type === 'FollowEvent' ? 'follow' : '';
          if (!cat) return null;
          var t = Date.parse(e.created_at) || 0;
          if (!t || t < since) return null;      // 只留窗口内的
          return {
            cat: cat, t: t, html: renderEvent(e),
            key: 'ev|' + (e.id || (e.type + '|' + (e.actor && e.actor.login) + '|' + e.created_at)),
            repo: cat === 'release' ? (e.repo && e.repo.name) : ''
          };
        }).filter(Boolean);
      }).catch(function () { return []; });
  }

  /*
    活动流的「数据源」表：每个源声明自己能喂哪几类，以及怎么取。

    以前是「一进页面六路全开」：公告 RSS、关注动态、我的仓库 star/fork、
    Star 仓库发版、建议搜索 —— 其中一半可能挂在**用户已经关掉**的分类上。
    现在按勾选**按需**取：某个源只要有一类被勾上且还没取过，就取一次；
    取过的留在池子里，取消勾选不删数据（划回来是瞬时的），也不会再发请求。
  */
  var FEED_SOURCES = [
    { cats: ['announce'], load: function () { return fetchAnnouncements(); } },
    { cats: ['release', 'star', 'repo', 'follow'], load: feedEvents },
    { cats: ['star', 'repo'], load: ownRepoActivity },
    { cats: ['release'], load: function (me, on) { return starredReleases(on); } },
    { cats: ['suggest'], load: starredSuggest }
  ];

  /** 热门仓库：原来的探索页（按今日/本周/本月 + 语言洗牌） */
  function exploreTrending(ctx, host) {

      var range = EXPLORE_SPEC[ctx.query.range] ? ctx.query.range : 'daily';
      var spec = EXPLORE_SPEC[range];
      var lang = ctx.query.lang || '';
      var langQ = lang ? ' language:' + lang : '';
      var per = explorePeriod(range);

      host.innerHTML =
        '<div class="seg-wrap" style="padding:10px 12px">' + UI.seg('eseg', [
          { key: 'daily', label: window.I18n.t("今日") }, { key: 'weekly', label: window.I18n.t("本周") }, { key: 'monthly', label: window.I18n.t("本月") }], range) + '</div>' +
        '<div class="chips" id="langs">' + ['', 'TypeScript', 'JavaScript', 'Python', 'Go', 'Rust', 'Java', 'Kotlin', 'Swift', 'C++', 'Vue', 'HTML'].map(function (l) {
          return '<span class="chip' + (lang === l ? ' active' : '') + '" data-l="' + U.esc(l) + '">' + (l || window.I18n.t('全部语言')) + '</span>';
        }).join('') + '</div>' +
        '<div id="eres">' + UI.skeleton(4) + '</div>';

      /*
        「今日 / 本周 / 本月」和语言 chips 换的只是这一页的取数参数，
        页面本身没变 —— 所以**不再走路由**，就地重画。

        为什么彻底不当路由跳转处理：这页的跳转以前只写 `?range=&lang=`，
        少了 `tab=trending` 就被 P.explore 当成探索页根视图，点一下
        「本周」整页退回探索页（上游源码就是这样）。上一版把参数补上了，
        但依赖链还在：任何一次路由往返只要丢了 tab（子视图 key 判定、lateral
        替换、WebView 的 replaceState 异常降级……），用户看到的就是同一件事
        —— 「点哪个按钮都回探索页」。

        现在把这条依赖整个拆掉：
          1. 只改数据参数，直接调 exploreTrending 重画这一块容器；
          2. 地址栏用 replaceState 静默同步（不触发 Router.render，不堆历史），
             失败也无所谓 —— 界面对不对不再取决于 URL。
      */
      function applyQuick(nextRange, nextLang) {
        var path = '/explore?tab=trending&range=' + nextRange + '&lang=' + encodeURIComponent(nextLang);
        try {
          if (window.history && history.replaceState) {
            history.replaceState({ ghRoute: true, depth: 0, lateral: true },
              '', location.pathname + location.search + '#' + path);
          }
        } catch (e) { /* 地址栏同步失败不影响重画 */ }
        exploreTrending({ query: { tab: 'trending', range: nextRange, lang: nextLang } }, host);
      }
      UI.$$('#eseg button', host).forEach(function (b) {
        b.onclick = function () { applyQuick(b.getAttribute('data-v'), lang); };
      });
      UI.$$('#langs .chip', host).forEach(function (c) {
        c.onclick = function () { applyQuick(range, c.getAttribute('data-l') || ''); };
      });

      var box = UI.$('#eres', host);
      if (!box) return;

      /* 翻哪一页由本期 key 决定：期一换，页就换，看到的仓库跟着换。 */
      var seed = exploreSeed(per.key + '|' + range + '|' + lang);
      var page = 1 + (seed % (spec.maxPage || 10));

      function load(pg) {
        var q = exploreStarRange(spec.minStar, spec.maxStar) +
                ' pushed:>' + per.since + langQ;
        /* 缓存到「下一期」为止：期内复用同一份结果，跨期自动重新取。
           这样既省请求，又保证过了那个点打开就是新的一批。 */
        window.API.get('/search/repositories', {
          q: q, sort: 'stars', order: 'desc', per_page: 100, page: pg
        }, { cache: per.expire }).then(function (res) {
          if (!document.body.contains(host)) return;
          var pool = ((res.data && res.data.items) || []).slice();
          /* 小众语言可能凑不满一页：退回第 1 页再看一次，别直接白屏 */
          if (pool.length < EXPLORE_PICK && pg !== 1) { load(1); return; }
          var pick = exploreShuffle(pool, seed).slice(0, EXPLORE_PICK);
          /* 抽出来以后按 star 降序摆：从上往下看就是「从大到小」 */
          pick.sort(function (a, b) {
            return (b.stargazers_count || 0) - (a.stargazers_count || 0);
          });
          box.innerHTML = pick.length ? '<div class="list">' + pick.map(function (r, i) {
            return '<button class="list-row" data-go="/' + U.esc(r.full_name) + '">' +
              '<span class="mono muted" style="width:22px;flex:none">' + (i + 1) + '</span>' +
              '<span class="row-main"><span class="row-title">' + U.esc(r.full_name) + '</span>' +
              /* repo-blurb：给翻译模块认的「仓库简介」标记。
               探索页 / 搜索结果 / 星标列表都是这一行，加了这个类，
               translate.js 就知道这行属于正文，可以被翻成中文。 */
              (r.description ? '<span class="row-desc repo-blurb">' + U.esc(r.description) + '</span>' : '') +
              '<span class="row-meta">' +
              (r.language ? '<span><i style="width:8px;height:8px;border-radius:50%;background:' + U.langColor(r.language) + ';display:inline-block"></i>' + U.esc(r.language) + '</span>' : '') +
              '<span>' + window.icon('star', 12) + U.num(r.stargazers_count) + '</span>' +
              '<span>' + window.icon('repo-forked', 12) + U.num(r.forks_count) + '</span>' +
              (r.pushed_at ? '<span>' + U.timeAgo(r.pushed_at) + window.I18n.t("更新</span>") : '') +
              '</span></span></button>';
          }).join('') + '</div>'
            : UI.empty('telescope', window.I18n.t("这个区间里还没凑出仓库"), window.I18n.t("换个语言或时间范围试试"));
          /*
            ⚠️ 这一句不能省 —— 探索页的「不翻译」就是漏了它。
            探索页的列表是**原地 innerHTML 重建**的，跟搜索页一个性质：
            不走 Router，既没有 pushState 也没有 hashchange，翻译模块
            用来判断「页面换了」的那两个信号一个都不会响。唯一能感知的
            只剩下 MutationObserver 那条兜底链，而它还要再等一拍才动手，
            于是经常错过、或者只翻到一部分（真机上就是「正在翻译 12 段，
            最后只出来 3 段」，剩下的停在英文）。
            touchTran 做两件事：先把本地缓存里的中文回填上，再把新段
            交给常规流程 —— 详见 page-home.js 里 touchTran 的注释。
          */
          touchTran(box);
        }).catch(function (e) {
          if (document.body.contains(host)) box.innerHTML = UI.errorBox(e);
        });
      }

      load(page);
    
  }

  /** 发现页：两个入口 + 活动流（分类可开关） */
  function exploreDiscover(host) {
    var cats = exploreCats();
    function entry(tab, icon, title, desc) {
      return '<button class="list-row" data-go="/explore?tab=' + tab + '">' +
        '<span style="flex:none;display:flex;align-items:center;color:var(--fg-muted)">' + window.icon(icon, 18) + '</span>' +
        '<span class="row-main"><span class="row-title">' + window.I18n.t(title) + '</span>' +
        '<span class="row-desc">' + window.I18n.t(desc) + '</span></span>' +
        '<span class="muted">' + window.icon('chevron-right', 14) + '</span></button>';
    }
    host.innerHTML = '<div class="page">' +
      '<div class="section-title">' + window.icon('telescope', 14) + ' ' + window.I18n.t("发现") + '</div>' +
      '<div class="card" style="padding:0;overflow:hidden">' +
      entry('trending', 'telescope', window.I18n.t('热门仓库'), window.I18n.t('今日 / 本周 / 本月 star 涨得最快的仓库')) +
      '</div>' +
      '<div class="section-title">' + window.icon('rss', 14) + ' ' + window.I18n.t("活动") +
      '<span style="margin-left:auto"><button class="btn sm" id="catbtn">' +
      window.icon('filter', 12) + ' ' + window.I18n.t("筛选") + '</button></span></div>' +
      '<div id="eact">' + UI.skeleton(4) + '</div>' +
      '</div>';

    /* 分类按钮不再平铺在页面上（六枚 chips 会把「活动」挤掉半屏），
       收进右上角「筛选」按钮的菜单里：点一下弹面板、逐项勾选，改一项立刻生效。
       按钮上带 `3/6` 这样的计数，收起状态下也能看出「现在筛掉了哪些」。 */
    function paintFilterBtn() {
      var b = UI.$('#catbtn', host); if (!b) return;
      var on = EXPLORE_CATS.filter(function (c) { return cats[c.key]; }).length;
      b.innerHTML = window.icon('filter', 12) + ' ' + window.I18n.t("筛选") +
        (on < EXPLORE_CATS.length
          ? ' <span class="muted">' + on + '/' + EXPLORE_CATS.length + '</span>'
          : '');
    }

    function openFilter() {
      function bodyHtml() {
        /* 时间范围放在最上面：它决定「看多长的一段」，比勾哪几类更靠前。
           数字框在文字右侧，和「下载设置」里慢阈值的排法一致 —— 填个数就走，
           不必再进下一层。 */
        return '<div class="list" style="margin:0 0 10px">' +
          UI.settingRow({
            title: window.I18n.t("时间范围"),
            desc: window.I18n.t("只显示这段时间内的活动，所有分类共用"),
            attrs: 'style="cursor:default"',
            control: UI.numBox({ id: 'exp-days', value: exploreDays(), unit: window.I18n.t("天"),
              attrs: 'min="' + EXPLORE_DAYS_MIN + '" max="' + EXPLORE_DAYS_MAX + '"' })
          }) + '</div>' +
          '<div class="muted" style="margin:0 0 8px">' +
          window.I18n.t("勾选要在活动里显示的分类") + '</div>' +
          EXPLORE_CATS.map(function (c) {
            var on = !!cats[c.key];
            var box = '<span class="opt-ico" style="width:20px;height:20px;border-radius:4px;display:flex;align-items:center;justify-content:center;' +
              (on ? 'background:var(--accent);color:var(--on-accent)' : 'border:1.5px solid var(--border)') + '">' +
              (on ? window.icon('check', 14) : '') + '</span>';
            return '<button class="opt" data-cat="' + c.key + '">' + box +
              '<span>' + window.I18n.t(c.label) + '</span></button>';
          }).join('');
      }
      UI.sheet({
        title: window.I18n.t("活动筛选"),
        icon: 'filter',
        body: bodyHtml(),
        foot: '<button class="btn primary block" id="catdone">' + window.I18n.t("完成") + '</button>',
        onMount: function (bodyEl, close) {
          function bind() {
            UI.$$('.opt[data-cat]', bodyEl).forEach(function (btn) {
              btn.onclick = function () {
                var k = btn.getAttribute('data-cat');
                if (cats[k]) {
                  cats[k] = false;
                  /* 全关掉就没东西可看了：至少留一类，别给一屏空白 */
                  if (!EXPLORE_CATS.some(function (c) { return cats[c.key]; })) {
                    cats[k] = true;
                    UI.toast(window.I18n.t("至少留一类"));
                  }
                } else {
                  cats[k] = true;
                }
                saveCats(cats);
                bodyEl.innerHTML = bodyHtml();
                bind();
                paintFilterBtn();
                /* 先按新勾选重画（取消勾选只重画、不发请求），
                   再去补「勾上来但还没取过」的分类，到齐了再补画一次。 */
                paintFeed();
                ensureLoad();
              };
            });
          }
          bind();
          /* 时间范围：失焦/回车校验，越界夹回 1～90 并写回框里 ——
             不留「框里 500、实际按 90 跑」这种对不上的状态。 */
          var dayIn = UI.$('#exp-days', bodyEl);
          if (dayIn) dayIn.onchange = function () {
            var v = Math.round(Number(dayIn.value));
            if (!isFinite(v)) v = exploreDays();
            if (v < EXPLORE_DAYS_MIN) v = EXPLORE_DAYS_MIN;
            if (v > EXPLORE_DAYS_MAX) v = EXPLORE_DAYS_MAX;
            dayIn.value = v;
            if (v === exploreDays()) return;
            applyDays(v);
            dayIn.blur();
            UI.toast(window.I18n.t("时间范围已更新：") + v + window.I18n.t(" 天"));
          };
          var done = UI.$('#catdone');
          if (done) done.onclick = close;
        }
      });
    }

    /* pool：所有**已经取过**的条目（跨分类共用一份，取消勾选不清空）；
       srcs：给每个数据源挂一个 done 标记 —— 判断「还要不要取」必须按源算，
       不能按分类算：关注动态这一个源同时管四类，按分类记就会在勾上兄弟分类时
       把同一个请求再发一遍。 */
    var pool = [], poolKeys = {};
    var srcs = FEED_SOURCES.map(function (src) {
      return { cats: src.cats, load: src.load, done: false, running: false };
    });

    /* 改窗口天数 = 换口径：池子、去重表、「已取过」标记一起作废，重新按新窗口取。
       公告那份缓存是**按旧窗口筛完才存的**，不丢掉的话放宽天数也看不到更早的条目。
       在飞的那几个请求不用打断 —— 它们的条目在 visibleItems() 里还会被新窗口再筛一次。 */
    function applyDays(n) {
      saveExploreDays(n);
      pool = []; poolKeys = {};
      srcs.forEach(function (src) { src.done = false; src.running = false; });
      try { window.Store.setJSON(ANNOUNCE_KEY, null); } catch (e) { }
      paintFeed();
      ensureLoad();
    }
    /* 合并去重：流式加载下，一个源会分好几批把**累计**结果交上来，
       不去重就会同一条上屏两次。条目自带 key（公告链接 / 事件 id /
       仓库+人+时间 / 仓库名），没有 key 的（旧数据）照旧直接收。 */
    function mergeItems(list) {
      if (!list || !list.length) return 0;
      var n = 0;
      list.forEach(function (it) {
        if (!it) return;
        if (it.key) {
          if (poolKeys[it.key]) return;
          poolKeys[it.key] = 1;
        }
        pool.push(it);
        n++;
      });
      return n;
    }

    /** 当前勾选下要显示的条目：按时间倒序，发行版同仓库只留最新一条 */
    function visibleItems() {
      var since = Date.now() - winMs();
      var all = pool.filter(function (it) {
        if (!cats[it.cat]) return false;
        /* 窗口兜底：任何分类都不显示窗口外的条目（「建议」没有时间，t=0，
           它自己已经按同一个窗口有推送筛过）。 */
        if (it.t && it.t < since) return false;
        return true;
      }).sort(function (a, b) { return (b.t || 0) - (a.t || 0); });
      var relSeen = {}, kept = [];
      all.forEach(function (it) {
        if (it.cat === 'release' && it.repo) {
          var k = it.repo.toLowerCase();
          if (relSeen[k]) return;
          relSeen[k] = 1;
        }
        kept.push(it);
      });
      return kept;
    }

    /* 按分类分组画，不按时间混排：六类内容形态差别太大（公告是外链、建议是仓库卡、
       其余是活动行），混在一起既读不出「现在发生了什么」，也看不出筛选起了作用。
       组内仍然按时间倒序。 */
    function paintFeed() {
      var box = UI.$('#eact', host); if (!box) return;
      var items = visibleItems();
      var html = '', total = 0;
      EXPLORE_CATS.forEach(function (c) {
        if (!cats[c.key]) return;
        var part = items.filter(function (it) { return it.cat === c.key; });
        if (!part.length) return;
        total += part.length;
        html += '<div class="section-title">' + window.I18n.t(c.label) + '</div>' +
          '<div class="list">' + part.map(function (it) { return it.html; }).join('') + '</div>';
      });
      var stillLoading = srcs.some(function (src) {
        return src.running && src.cats.some(function (k) { return cats[k]; });
      });
      if (!total) {
        if (stillLoading) { box.innerHTML = UI.skeleton(3); return; }
        box.innerHTML = UI.empty('rss', window.I18n.t("这几类暂时没有内容"),
          window.I18n.t("用右上角「筛选」多勾几类，或稍后下拉刷新"));
        return;
      }
      if (stillLoading) {
        html += '<div class="muted tiny" style="padding:12px 16px">' +
          window.I18n.t("正在读取其余分类…") + '</div>';
      }
      box.innerHTML = html;
      bindEvents(box);
      /* 活动流同样是原地重建：发版说明、仓库简介、议题摘要都要能立刻翻。
         放在 bindEvents 之后 —— 翻译只改文本节点，不会碰事件绑定。 */
      touchTran(box);
      /* 公告行是外链：站内没有对应路由，交给系统浏览器 */
      UI.$$('[data-web]', box).forEach(function (el) {
        el.onclick = function (ev) {
          ev.preventDefault();
          var u = el.getAttribute('data-web');
          window.openWeb(u);
        };
      });
    }

    /* 只取「当前勾选、且还没取过」的分类。同一个源可能一次喂好几类
       （比如关注动态一次能出星标/仓库/关注/发行版），所以按源判断，不按类判断。 */
    function ensureLoad() {
      var me = window.Session.user && window.Session.user.login;
      if (!me) return Promise.resolve();
      var want = EXPLORE_CATS.filter(function (c) { return cats[c.key]; })
        .map(function (c) { return c.key; });
      var jobs = [];
      function repaint() {
        if (!document.body.contains(host)) return;
        paintFeed();
      }
      srcs.forEach(function (src) {
        if (src.done) return;
        /* 一个源一次把它负责的几类全取回来，所以只要有一类被勾上就取，
           取完这一源全部算 done；下次勾上兄弟分类不再重复请求。 */
        if (!src.cats.some(function (k) { return want.indexOf(k) >= 0; })) return;
        src.done = true;
        src.running = true;
        /* 兜底：不设上限时，一个卡住的源（比如公告 RSS 那条站外连接一直不回）
           会让「正在读取其余分类…」永远挂在底部。20 秒后一律收工。 */
        var guard = setTimeout(function () {
          if (!src.running) return;
          src.running = false;
          repaint();
        }, 20000);
        jobs.push(src.load(me, function (partial) {
          /* 流式：这个源扫完一批就交一次，立刻合并上屏 ——
             不再等「所有源都到齐」那一下才出内容。 */
          mergeItems(partial);
          repaint();
        }).catch(function () { return []; }).then(function (list) {
          clearTimeout(guard);
          src.running = false;
          mergeItems(list);
        }));
      });
      if (!jobs.length) return Promise.resolve();
      /* 先把已有内容/骨架摆出来，别让面板空着等第一批回来 */
      repaint();
      return Promise.all(jobs).then(function () {
        repaint();                  // 收尾：去掉「正在读取…」那行
      });
    }

    paintFilterBtn();
    var cbtn = UI.$('#catbtn', host);
    if (cbtn) cbtn.onclick = openFilter;
    var me = window.Session.user && window.Session.user.login;
    if (!me) {
      var box = UI.$('#eact', host);
      if (box) box.innerHTML = UI.empty('rss', window.I18n.t("登录后才能看到活动"),
        window.I18n.t("活动来自你关注的人和你 Star 的仓库"));
      return;
    }
    ensureLoad().catch(function (e) {
      var box = UI.$('#eact', host);
      if (box) box.innerHTML = UI.errorBox(e);
    });
  }

  P.explore = {
    tab: 'explore',
    title: function () { return window.I18n.t("探索"); },
    render: function (ctx, host) {
      var tab = ctx.query.tab || '';
      /* 兜底：`?range=` / `?lang=` 只有热门仓库这一个页面在用。任何来源
         （旧书签、外部深链、某次跳转把 tab 弄丢）只要带着这两个参数之一
         进来，就按热门仓库渲染，别再掉回探索页根视图。 */
      if (!tab && (ctx.query.range || ctx.query.lang)) tab = 'trending';
      if (tab === 'trending') return exploreTrending(ctx, host);
      return exploreDiscover(host);
    }
  };

  /* ================= 我的议题 / PR（搜索视图） ================= */
  function mineView(kind) {
    return {
      title: kind === 'pr' ? window.I18n.t("我的拉取请求") : window.I18n.t('我的议题'),
      render: function (ctx, host) {
        if (!window.Session.isLogin) return needLogin(host);
        var state = ctx.query.state || 'open';
        var pagePath = kind === 'pr' ? '/pulls/mine' : '/issues/mine';
        /* 共用列表面板（UI.listPanel）：「我的议题」「我的 PR」「我的 Gist」和
           账号名下各 tab 都是同一副骨架 —— 分段 + 搜索 + 列表 + 骨架/空态/尾行。
           这里只管把行画进 p.body，并在每批到达后让面板按关键词再筛一遍。 */
        var p = UI.listPanel(host, {
          id: 'mi',
          seg: {
            items: [{ key: 'open', label: window.I18n.t('待处理') },
                    { key: 'closed', label: window.I18n.t('已完成') },
                    { key: 'all', label: window.I18n.t('全部') }],
            value: state
          },
          search: window.I18n.t('筛选标题、仓库名或编号'),
          tip: window.I18n.t('没有匹配的条目'),
          skeleton: 4
        });
        /* 三档是同一页的筛选档，不是往里走一层：replace 换掉当前这条历史。
           用 go() 会每切一次压一条，切三次再按返回得把三档倒着走一遍。 */
        p.onSeg = function (v) { window.Router.replace(pagePath + '?state=' + v); };

        var q = 'is:' + (kind === 'pr' ? 'pr' : 'issue') + ' involves:@me' +
          (state !== 'all' ? ' is:' + state : '') + ' archived:false';

        /* 流式上屏：一页 50 条、最多两页 —— 第 51 条起以前永远看不到 */
        var box = p.body;
        var seen = {}, rows = [], painted = false, doneAll = false;
        if (!box) return;

        function repoOf(i) { return (i.repository_url || '').replace('https://api.github.com/repos/', ''); }

        function rowHtml(i) {
          var repo = repoOf(i);
          var isPR = !!i.pull_request;
          /* data-q：这一行能被搜到的全部文字（标题 + 仓库 + 编号），面板按它筛 */
          var hay = ((i.title || '') + ' ' + repo + ' #' + i.number).toLowerCase();
          return '<button class="list-row" data-q="' + U.esc(hay) + '" data-go="/' + U.esc(repo) + '/' +
            (isPR ? 'pull/' : 'issues/') + i.number + '">' +
            '<span style="margin-top:2px;color:' + (i.state === 'open' ? 'var(--success)' : 'var(--done)') + '">' +
            window.icon(isPR ? 'git-pull-request' : (i.state === 'open' ? 'issue-opened' : 'issue-closed'), 16) + '</span>' +
            '<span class="row-main"><span class="row-title tr-body">' + U.esc(i.title) + '</span>' +
            '<span class="row-desc">' + U.esc(repo) + ' #' + i.number + ' · ' + U.timeAgo(i.updated_at) + '</span>' +
            (i.comments ? '<span class="row-meta"><span>' + window.icon('comment', 12) + i.comments + '</span></span>' : '') +
            '</span></button>';
        }

        function paint(all, done) {
          if (!document.body.contains(box)) return;
          (all || []).forEach(function (i) {
            if (!i || seen[i.id]) return;
            seen[i.id] = 1;
            rows.push(rowHtml(i));
          });
          if (done) doneAll = true;
          if (!rows.length) {
            /* 一条都还没到、也还没取完 —— 骨架留着，别先摆「没有相关内容」 */
            if (!doneAll) return;
            box.innerHTML = UI.empty('check', window.I18n.t("没有相关内容"), '');
            return;
          }
          painted = true;
          box.innerHTML = '<div class="list">' + rows.join('') + '</div>' +
            (doneAll ? '' : '<div class="stream-foot">' + window.I18n.t('正在读取…') + '</div>');
          bindRepoCards(box);
          touchTran(box);
          p.filter();          /* 关键词没变也要跑：新到的行同样得按它筛 */
        }

        return window.API.paged('/search/issues', { q: q, per_page: 50, sort: 'updated' }, 2, null,
          function (all, done) {
            paint(all, done);
          }).catch(function (e) {
            if (!painted && document.body.contains(box)) box.innerHTML = UI.errorBox(e);
            else UI.toast(window.I18n.t('读取失败：') + e.message);
          });
      }
    };
  }
  P.issuesMine = mineView('issue');
  P.pullsMine = mineView('pr');

  function needLogin(host) {
    host.innerHTML = '<div class="page"><div class="card" style="padding:20px;text-align:center">' +
      window.I18n.t('<div class="muted mb12">此功能需要登录后使用</div>') +
      window.I18n.t('<button class="btn primary block" id="lg">去登录</button></div></div>');
    UI.$('#lg', host).onclick = function () { window.Router.go('/login'); };
  }
  window.needLogin = needLogin;

  /*
    启动页可以直接指向这枚按钮（设置 → 启动页 → 「快捷地址」）：
    开机跳完首页就按它分流打开 —— 站内路由走 Router，附件走下载器，其余给系统浏览器。
    分流规则只在 openShortcut() 里有一份，这里不复制。
    挂 `window.HomeShortcut` 而不是 `App.xxx`：这个文件在 app.js **之前**加载，
    那时 window.App 还不存在（挂在它身上会直接抛错，等于没挂）。
  */
  window.HomeShortcut = { open: function () { openShortcut(homeShortcut()); } };

  UI.errorBox = function (e) {
    /* 限流时给倒计时（UI.rateSpan 里那个 [data-rate] 由全局 ticker 每秒刷新），
       其余按 401 / 网络两类给话术。 */
    var hint = e.rateLimited
      ? (UI.rateSpan ? UI.rateSpan(e) : window.I18n.t('API 调用频率已达上限，登录可提升到 5000 次/小时。'))
      : e.status === 401 ? window.I18n.t('令牌无效，请重新登录。') : window.I18n.t('请检查网络后下拉重试。');
    return UI.empty({
      icon: 'alert', title: e.message || window.I18n.t('加载失败'), desc: hint, raw: 1,
      actions: window.I18n.t('<button class="btn mt12" onclick="window.Router.reload()">重试</button>')
    });
  };
})();
