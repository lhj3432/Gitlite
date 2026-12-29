/* ============================================================
 * repo-extras.js —— 仓库「分析 / 安全 / 分支标签管理」三组只读面板
 *
 * 这一批都是 GitHub 官方 REST 里现成、但界面上一直没露出来的能力，
 * 按「一个入口一张全屏弹层」的方式挂到仓库设置页与分支、标签页上：
 *
 *   · 流量      /traffic/views|clones|popular/referrers|popular/paths（需 push 权限）
 *   · 统计      /stats/contributors|commit_activity|participation|punch_card
 *               —— 这四个接口首次请求可能返回 **202**（服务端正在算），必须重试
 *   · 社区健康度 /community/profile
 *   · Pages     /pages、/pages/builds
 *   · 分支保护  /branches/{b}/protection + /rulesets
 *   · 分支标签   Git Data refs 的增删（创建要 sha，删除要 ref 全名）
 *   · 用户动态  /users/{login}/events/public
 *
 * 口径：**全部只读或只动 Git ref**，不改任何仓库设置；权限不足时给一句
 * 人话（403 = 需要写权限 / 私有数据），不假装成功。
 * ============================================================ */
(function () {
  'use strict';

  var T = function (s) { return window.I18n.t(s); };
  /* 工具对象的全局名是 window.Util —— 这里原来写成 window.U，
     而 window.U 根本不存在（各页面文件里的 `var U = window.Util` 是模块内
     局部别名）。后果是这一整个文件里每个走 esc() 的面板在渲染时都会抛
     TypeError，而且异常发生在 .then 里 → 被 .catch 再吞一次 →
     界面永远停在骨架屏上（「最近动态」点了没内容就是这么来的）。
     统一走 window.Util，并且再兜一层：取不到就原样返回字符串，绝不抛。 */
  var util = function () { return window.Util || window.U || null; };
  var esc = function (s) {
    var u = util();
    var v = s == null ? '' : String(s);
    return u && u.esc ? u.esc(v) : v;
  };
  var ago = function (t) {
    var u = util();
    if (u && u.timeAgo) return u.timeAgo(t);
    return t ? String(t).slice(0, 10) : '';
  };

  /* ---------- 小工具 ---------- */

  function sheet(title, body, onMount, full) {
    return window.UI.sheet({ title: title, body: body, full: full !== false, onMount: onMount });
  }

  function canPush(repo) {
    var p = (repo && repo.permissions) || {};
    return !!(p.push || p.admin || p.maintain);
  }

  function errText(e) {
    var st = e && e.status;
    if (st === 403) return T('没有权限（私有数据需要对该仓库的写权限）');
    if (st === 404) return T('这个仓库没有这项数据');
    if (st === 451) return T('仓库因法律原因不可用');
    return (e && e.message) || T('读取失败');
  }

  function fail(err) {
    return '<div class="card" style="padding:14px"><div class="muted tiny">' + esc(err) + '</div></div>';
  }

  /** 202 = 服务端正在现算这份统计，官方建议稍后再请求一次 */
  function withStatRetry(path, params, tries) {
    tries = tries == null ? 4 : tries;
    function once(n) {
      return window.API.get(path, params, { cache: 0 }).catch(function (e) {
        var st = e && e.status;
        if (st === 202 && n < tries) {
          return new Promise(function (r) { setTimeout(r, 1200); }).then(function () { return once(n + 1); });
        }
        throw e;
      });
    }
    return once(0);
  }

  /** 迷你柱状图：一列一个值，宽度自适应 */
  function bars(values, labels, color) {
    var max = 0;
    values.forEach(function (v) { if (v > max) max = v; });
    if (!max) max = 1;
    return '<div style="display:flex;align-items:flex-end;gap:2px;height:96px;padding:6px 0">' +
      values.map(function (v, i) {
        var h = Math.max(2, Math.round(v / max * 88));
        return '<div title="' + esc(labels && labels[i] || '') + '" style="flex:1;min-width:2px;height:' + h +
          'px;background:' + (color || 'var(--accent)') + ';border-radius:2px;opacity:' + (v ? '.85' : '.25') + '"></div>';
      }).join('') + '</div>';
  }

  function statRow(label, value) {
    return '<div class="rowflex" style="padding:7px 0;border-bottom:1px solid var(--border-muted)">' +
      '<span class="grow muted tiny">' + esc(label) + '</span>' +
      '<span class="mono tiny">' + esc(value) + '</span></div>';
  }

  /* ============================================================
   * 一、流量（最近 14 天）
   * ============================================================ */

  function traffic(repo) {
    var full = repo.full_name;
    sheet(T('流量分析'), '<div id="tr-body">' + window.UI.skeleton(3) + '</div>', function (body) {
      var host = body.querySelector('#tr-body');
      Promise.all([
        window.API.get('/repos/' + full + '/traffic/views', null, { cache: 0 }).catch(function (e) { return { __e: e }; }),
        window.API.get('/repos/' + full + '/traffic/clones', null, { cache: 0 }).catch(function (e) { return { __e: e }; }),
        window.API.get('/repos/' + full + '/traffic/popular/referrers', null, { cache: 0 }).catch(function () { return { data: [] }; }),
        window.API.get('/repos/' + full + '/traffic/popular/paths', null, { cache: 0 }).catch(function () { return { data: [] }; })
      ]).then(function (rs) {
        if (rs[0].__e || rs[1].__e) {
          host.innerHTML = fail(errText(rs[0].__e || rs[1].__e));
          return;
        }
        var views = rs[0].data || {}, clones = rs[1].data || {};
        var refs = (rs[2].data || []).slice(0, 10), paths = (rs[3].data || []).slice(0, 10);
        var vd = views.views || [], cd = clones.clones || [];
        var day = function (x) { return String(x.timestamp || '').slice(5, 10); };

        host.innerHTML =
          '<div class="card" style="padding:14px">' +
          '<div class="rowflex"><b class="grow">' + T('浏览量') + '</b>' +
          '<span class="mono tiny">' + (views.count || 0) + ' / ' + (views.uniques || 0) + '</span></div>' +
          bars(vd.map(function (x) { return x.count; }), vd.map(day)) +
          '<div class="muted tiny" style="text-align:right">' + T('总计 / 独立访客') + '</div>' +
          '</div>' +
          '<div class="card" style="padding:14px;margin-top:10px">' +
          '<div class="rowflex"><b class="grow">' + T('克隆') + '</b>' +
          '<span class="mono tiny">' + (clones.count || 0) + ' / ' + (clones.uniques || 0) + '</span></div>' +
          bars(cd.map(function (x) { return x.count; }), cd.map(day), 'var(--success)') +
          '<div class="muted tiny" style="text-align:right">' + T('总计 / 独立克隆者') + '</div>' +
          '</div>' +
          '<div class="section-title">' + window.icon('link-external', 14) + T(' 来源站点') + '</div>' +
          (refs.length ? '<div class="card" style="padding:14px">' + refs.map(function (r) {
            return statRow(r.referrer + ' · ' + T('浏览') + ' ' + r.count + ' / ' + T('独立') + ' ' + r.uniques, '');
          }).join('') + '</div>' : '<div class="muted tiny" style="padding:0 4px">' + T('暂无来源数据') + '</div>') +
          '<div class="section-title">' + window.icon('file', 14) + T(' 热门页面') + '</div>' +
          (paths.length ? '<div class="card" style="padding:14px">' + paths.map(function (p) {
            return '<div class="rowflex" style="padding:7px 0;border-bottom:1px solid var(--border-muted)">' +
              '<span class="grow mono tiny" style="word-break:break-all">' + esc(p.path) + '</span>' +
              '<span class="mono tiny">' + p.count + ' / ' + p.uniques + '</span></div>';
          }).join('') + '</div>' : '<div class="muted tiny" style="padding:0 4px">' + T('暂无页面数据') + '</div>') +
          '<div class="muted tiny" style="padding:10px 4px">' + T('官方只保留最近 14 天的流量数据。') + '</div>';
      }).catch(function (e) { host.innerHTML = fail(errText(e)); });
    });
  }

  /* ============================================================
   * 二、仓库统计
   * ============================================================ */

  function stats(repo) {
    var full = repo.full_name;
    sheet(T('仓库统计'), '<div id="st-body">' + window.UI.skeleton(4) + '</div>', function (body) {
      var host = body.querySelector('#st-body');
      Promise.all([
        withStatRetry('/repos/' + full + '/stats/commit_activity'),
        withStatRetry('/repos/' + full + '/stats/participation'),
        withStatRetry('/repos/' + full + '/stats/punch_card'),
        withStatRetry('/repos/' + full + '/stats/contributors')
      ]).then(function (rs) {
        var weeks = (rs[0].data || []).slice(-26);
        var part = rs[1].data || {};
        var punch = rs[2].data || [];
        var contrib = (rs[3].data || []).slice().sort(function (a, b) { return b.total - a.total; }).slice(0, 10);

        /* punch_card 的格式是 [星期(0=周日), 小时, 次数] */
        var grid = [];
        for (var d = 0; d < 7; d++) { grid.push(new Array(24).fill(0)); }
        punch.forEach(function (x) {
          if (!x || x.length < 3) return;
          var dd = x[0], hh = x[1], cc = x[2];
          if (dd >= 0 && dd < 7 && hh >= 0 && hh < 24) grid[dd][hh] += cc;
        });
        var pmax = 0;
        grid.forEach(function (row) { row.forEach(function (v) { if (v > pmax) pmax = v; }); });
        var dnames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map(T);

        host.innerHTML =
          '<div class="card" style="padding:14px">' +
          '<div class="rowflex"><b class="grow">' + T('每周提交（最近 26 周）') + '</b>' +
          '<span class="mono tiny">' + weeks.reduce(function (s, w) { return s + (w.total || 0); }, 0) + '</span></div>' +
          bars(weeks.map(function (w) { return w.total || 0; }),
            weeks.map(function (w) { return new Date(w.week * 1000).toISOString().slice(5, 10); })) +
          '</div>' +

          '<div class="card" style="padding:14px;margin-top:10px">' +
          '<div class="rowflex"><b class="grow">' + T('我自己 / 所有人（每周）') + '</b></div>' +
          bars((part.all || []).map(function (v, i) { return v; }),
            (part.all || []).map(function (v, i) { return tf('第 {n} 周', { n: i + 1 }); }), 'var(--attention)') +
          '<div class="muted tiny">' + T('所有人合计最近 52 周：') + ((part.all || []).reduce(function (a, b) { return a + b; }, 0)) +
          ' · ' + T('其中我：') + ((part.owner || []).reduce(function (a, b) { return a + b; }, 0)) + '</div>' +
          '</div>' +

          '<div class="card" style="padding:14px;margin-top:10px">' +
          '<b>' + T('提交时段分布') + '</b>' +
          '<div class="muted tiny" style="margin:6px 0 8px">' + T('横轴 0–23 时，纵轴周日到周六；颜色越深提交越多。') + '</div>' +
          '<div style="display:flex;flex-direction:column;gap:2px">' + grid.map(function (row, di) {
            return '<div style="display:flex;gap:2px;align-items:center">' +
              '<span class="muted tiny" style="width:16px">' + dnames[di] + '</span>' +
              row.map(function (v) {
                var a = pmax ? Math.max(0.06, v / pmax) : 0.06;
                return '<div title="' + dnames[di] + ' ' + ('0' + v).slice(-2) + '" style="flex:1;height:12px;border-radius:2px;background:var(--accent);opacity:' + a.toFixed(2) + '"></div>';
              }).join('') + '</div>';
          }).join('') + '</div></div>' +

          '<div class="section-title">' + window.icon('people', 14) + T(' 提交最多的贡献者') + '</div>' +
          (contrib.length ? '<div class="card" style="padding:6px">' + contrib.map(function (c) {
            var who = (c.author && c.author.login) || (c.author && c.author.name) || T('匿名');
            var av = (c.author && c.author.avatar_url) || '';
            return '<button class="list-row" data-u="' + esc((c.author && c.author.login) || '') + '">' +
              (av ? '<img src="' + esc(av) + '" width="22" height="22" style="border-radius:50%;flex:none" alt="">' : '') +
              '<span class="row-main"><span class="row-title">' + esc(who) + '</span>' +
              '<span class="row-desc">' + (c.total || 0) + T(' 次提交') + '</span></span></button>';
          }).join('') + '</div>' : '<div class="muted tiny" style="padding:0 4px">' + T('暂无贡献者数据') + '</div>') +
          '<div class="muted tiny" style="padding:10px 4px">' + T('统计由 GitHub 现算，仓库刚有推送时可能要等几秒。') + '</div>';

        window.UI.$$('[data-u]', host).forEach(function (b) {
          b.onclick = function () {
            var u = b.getAttribute('data-u');
            if (u) window.Router.go('/' + u);
          };
        });
      }).catch(function (e) { host.innerHTML = fail(errText(e)); });
    });
  }

  /* ============================================================
   * 三、社区健康度
   * ============================================================ */

  function community(repo) {
    var full = repo.full_name;
    sheet(T('社区健康度'), '<div id="cm-body">' + window.UI.skeleton(2) + '</div>', function (body) {
      var host = body.querySelector('#cm-body');
      window.API.get('/repos/' + full + '/community/profile', null, { cache: 300000 }).then(function (r) {
        var d = r.data || {};
        var files = d.files || {};
        var pct = d.health_percentage || 0;
        var items = [
          ['readme', T('README 说明文档')],
          ['license', T('许可证')],
          ['contributing', T('贡献指南')],
          ['code_of_conduct', T('行为准则')],
          ['issue_template', T('议题模板')],
          ['pull_request_template', T('合并请求模板')]
        ];
        host.innerHTML =
          '<div class="card" style="padding:16px;text-align:center">' +
          '<div style="font-size:30px;font-weight:600">' + pct + '%</div>' +
          '<div class="muted tiny">' + T('社区健康度（官方口径，按必备文件齐全度算）') + '</div>' +
          '</div>' +
          '<div class="card" style="padding:8px;margin-top:10px">' + items.map(function (it) {
            var f = files[it[0]];
            var ok = !!(f && (f.url || (Array.isArray(f) ? f.length : false)));
            var name = Array.isArray(f) ? (f[0] || {}).name : (f && f.name) || '';
            return '<div class="rowflex" style="padding:9px 6px;border-bottom:1px solid var(--border-muted)">' +
              '<span style="color:' + (ok ? 'var(--success)' : 'var(--fg-muted)') + ';margin-right:8px">' +
              window.icon(ok ? 'check-circle-fill' : 'circle', 15) + '</span>' +
              '<span class="grow">' + esc(it[1]) + (name ? '<span class="muted tiny mono"> · ' + esc(name) + '</span>' : '') + '</span>' +
              '</div>';
          }).join('') + '</div>' +
          '<div class="muted tiny" style="padding:10px 4px">' + T('点开仓库文件就能补：缺少的项在网页版对应目录里新建同名文件即可。') + '</div>';
      }).catch(function (e) { host.innerHTML = fail(errText(e)); });
    });
  }

  /* ============================================================
   * 四、GitHub Pages
   * ============================================================ */

  function pages(repo) {
    var full = repo.full_name;
    sheet('GitHub Pages', '<div id="pg-body">' + window.UI.skeleton(2) + '</div>', function (body) {
      var host = body.querySelector('#pg-body');
      window.API.get('/repos/' + full + '/pages', null, { cache: 60000 }).then(function (r) {
        var d = r.data || {};
        window.API.get('/repos/' + full + '/pages/builds', { per_page: 5 }, { cache: 60000 })
          .catch(function () { return { data: [] }; }).then(function (br) {
          var builds = (br && br.data) || [];
          host.innerHTML =
            '<div class="card" style="padding:14px">' +
            statRow(T('站点地址'), d.html_url || '—') +
            statRow(T('状态'), d.status || '—') +
            statRow(T('来源'), (d.source && (d.source.branch + ' / ' + d.source.path)) || '—') +
            statRow(T('自定义域名'), d.cname || '—') +
            statRow(T('强制 HTTPS'), d.https_enforced ? T('已开启') : T('未开启')) +
            (d.html_url ? '<button class="btn block mt12" id="pg-open">' + window.icon('link-external', 15) + ' ' + T('打开站点') + '</button>' : '') +
            '</div>' +
            '<div class="section-title">' + window.icon('clock', 14) + T(' 最近构建') + '</div>' +
            (builds.length ? '<div class="card" style="padding:6px">' + builds.map(function (b) {
              /* 构建说明是自由文本，长的时候会顶出自己那一格、把状态和「N 天前」压在底下。
                 给它 min-width:0 + 省略号，状态与时间 flex:none 不许被挤，
                 三格之间改用 gap —— 谁也不覆盖谁。 */
              return '<div class="rowflex" style="padding:8px 6px;border-bottom:1px solid var(--border-muted);gap:8px">' +
                '<span class="grow mono tiny" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
                esc(b.commit || '') + '</span>' +
                '<span class="tiny" style="flex:none">' + esc(b.status || '') + '</span>' +
                '<span class="muted tiny" style="flex:none">' + esc(ago(b.updated_at)) + '</span></div>';
            }).join('') + '</div>' : '<div class="muted tiny" style="padding:0 4px">' + T('还没有构建记录') + '</div>');

          var go = host.querySelector('#pg-open');
          if (go) go.onclick = function () {
            window.openWeb(d.html_url);
          };
        });
      }).catch(function (e) {
        host.innerHTML = (e && e.status === 404)
          ? fail(T('这个仓库没有启用 GitHub Pages。'))
          : fail(errText(e));
      });
    });
  }

  /* ============================================================
   * 五、分支保护 / Rulesets
   * ============================================================ */

  function protectionList(repo) {
    var full = repo.full_name;
    sheet(T('分支保护 / 规则集'), '<div id="bp-body">' + window.UI.skeleton(3) + '</div>', function (body) {
      var host = body.querySelector('#bp-body');
      Promise.all([
        window.API.get('/repos/' + full + '/branches', { per_page: 100 }, { cache: 30000 }).catch(function (e) { return { __e: e }; }),
        window.API.get('/repos/' + full + '/rulesets', null, { cache: 60000 }).catch(function () { return { data: [] }; })
      ]).then(function (rs) {
        if (rs[0].__e) { host.innerHTML = fail(errText(rs[0].__e)); return; }
        var branches = rs[0].data || [];
        var rulesets = (rs[1].data || []);
        var prot = branches.filter(function (b) { return b.protected; });
        var rest = branches.filter(function (b) { return !b.protected; }).slice(0, 30);

        host.innerHTML =
          '<div class="section-title">' + window.icon('shield', 14) + T(' 已受保护的分支') + '</div>' +
          (prot.length ? '<div class="card" style="padding:6px">' + prot.map(function (b) {
            return '<button class="list-row" data-b="' + esc(b.name) + '">' +
              window.icon('lock', 15) +
              '<span class="row-main"><span class="row-title mono">' + esc(b.name) + '</span>' +
              '<span class="row-desc">' + T('点开查看保护规则') + '</span></span>' +
              window.icon('chevron-right', 16) + '</button>';
          }).join('') + '</div>'
            : '<div class="muted tiny" style="padding:0 4px 6px">' + T('这个仓库还没有受保护的分支。') + '</div>') +

          '<div class="section-title">' + window.icon('git-branch', 14) + T(' 其它分支') + '</div>' +
          (rest.length ? '<div class="card" style="padding:6px">' + rest.map(function (b) {
            return '<button class="list-row" data-b="' + esc(b.name) + '">' +
              window.icon('git-branch', 15) +
              '<span class="row-main"><span class="row-title mono">' + esc(b.name) + '</span></span>' +
              window.icon('chevron-right', 16) + '</button>';
          }).join('') + '</div>'
            : '<div class="muted tiny" style="padding:0 4px 6px">' + T('没有其它分支') + '</div>') +

          '<div class="section-title">' + window.icon('list-unordered', 14) + T(' 规则集（Rulesets）') + '</div>' +
          (rulesets.length ? '<div class="card" style="padding:6px">' + rulesets.map(function (x) {
            return '<button class="list-row" data-rs="' + esc(x.id) + '">' +
              window.icon('shield', 15) +
              '<span class="row-main"><span class="row-title">' + esc(x.name || ('#' + x.id)) + '</span>' +
              '<span class="row-desc">' + esc(x.target || '') + ' · ' + esc(x.enforcement || '') + '</span></span>' +
              window.icon('chevron-right', 16) + '</button>';
          }).join('') + '</div>'
            : '<div class="muted tiny" style="padding:0 4px 6px">' + T('没有规则集，或当前令牌无权读取（需要管理员权限）。') + '</div>') +

          '<div class="muted tiny" style="padding:10px 4px">' +
          T('这里只能查看。要在手机上改保护规则，请到网页版仓库 Settings → Branches。') + '</div>';

        window.UI.$$('[data-b]', host).forEach(function (b) {
          b.onclick = function () { protectionOf(full, b.getAttribute('data-b')); };
        });
        window.UI.$$('[data-rs]', host).forEach(function (b) {
          b.onclick = function () { rulesetDetail(full, b.getAttribute('data-rs')); };
        });
      }).catch(function (e) { host.innerHTML = fail(errText(e)); });
    });
  }

  function protectionOf(full, branch) {
    sheet(branch, '<div id="bp1">' + window.UI.skeleton(2) + '</div>', function (body) {
      var host = body.querySelector('#bp1');
      window.API.get('/repos/' + full + '/branches/' + encodeURIComponent(branch) + '/protection',
        null, { cache: 30000 }).then(function (r) {
        var d = r.data || {};
        var pr = d.required_pull_request_reviews || null;
        var sc = d.required_status_checks || null;
        var lines = [];
        var yes = T('需要'), no = T('不需要');
        lines.push([T('强制所有协作者遵守（含管理员）'), d.enforce_admins && d.enforce_admins.enabled ? T('是') : T('否')]);
        lines.push([T('合并前必须提 PR / 评审'), pr ? yes : no]);
        if (pr) {
          lines.push([T('  最少批准数'), String(pr.required_approving_review_count || 0)]);
          lines.push([T('  要求 CODEOWNERS 评审'), pr.require_code_owner_reviews ? T('是') : T('否')]);
          lines.push([T('  新提交自动作废旧批准'), pr.dismiss_stale_reviews ? T('是') : T('否')]);
        }
        lines.push([T('必须通过状态检查'), sc ? yes : no]);
        if (sc && sc.contexts && sc.contexts.length) {
          lines.push([T('  检查项'), sc.contexts.slice(0, 6).join(', ')]);
        }
        lines.push([T('要求线性历史'), d.required_linear_history && d.required_linear_history.enabled ? T('是') : T('否')]);
        lines.push([T('允许强制推送'), d.allow_force_pushes && d.allow_force_pushes.enabled ? T('允许') : T('不允许')]);
        lines.push([T('允许删除分支'), d.allow_deletions && d.allow_deletions.enabled ? T('允许') : T('不允许')]);
        lines.push([T('会话必须已解决'), d.required_conversation_resolution && d.required_conversation_resolution.enabled ? T('是') : T('否')]);
        lines.push([T('锁定分支'), d.lock_branch && d.lock_branch.enabled ? T('是') : T('否')]);
        var rest = d.restrictions;
        lines.push([T('推送白名单'), rest ? T('已限制（用户/团队/应用）') : T('未限制')]);

        host.innerHTML = '<div class="card" style="padding:6px 14px">' +
          lines.map(function (x) {
            return '<div class="rowflex" style="padding:9px 0;border-bottom:1px solid var(--border-muted)">' +
              '<span class="grow tiny">' + esc(x[0]) + '</span>' +
              '<span class="mono tiny">' + esc(x[1]) + '</span></div>';
          }).join('') + '</div>';
      }).catch(function (e) {
        host.innerHTML = (e && e.status === 404)
          ? fail(T('这个分支没有保护规则（或当前令牌权限不足，需 admin 才能读取细节）。'))
          : fail(errText(e));
      });
    });
  }

  function rulesetDetail(full, id) {
    sheet(T('规则集'), '<div id="rs1">' + window.UI.skeleton(2) + '</div>', function (body) {
      var host = body.querySelector('#rs1');
      window.API.get('/repos/' + full + '/rulesets/' + id, null, { cache: 60000 }).then(function (r) {
        var d = r.data || {};
        var rules = d.rules || [];
        var conds = d.conditions || {};
        var refName = (conds.ref_name && conds.ref_name.include || []).join(', ');
        host.innerHTML =
          '<div class="card" style="padding:14px">' +
          statRow(T('名称'), d.name || '') +
          statRow(T('执行方式'), d.enforcement || '') +
          statRow(T('作用目标'), d.target || '') +
          statRow(T('匹配引用'), refName || '—') +
          statRow(T('绕过者'), String((d.bypass_actors || []).length)) +
          '</div>' +
          '<div class="section-title">' + window.icon('list-unordered', 14) + T(' 规则明细') + '</div>' +
          (rules.length ? '<div class="card" style="padding:6px 14px">' + rules.map(function (x) {
            var params = x.parameters ? JSON.stringify(x.parameters) : '';
            return '<div style="padding:9px 0;border-bottom:1px solid var(--border-muted)">' +
              '<div class="tiny"><b>' + esc(x.type) + '</b></div>' +
              (params && params !== '{}' ? '<div class="muted tiny mono" style="word-break:break-all;margin-top:3px">' + esc(params) + '</div>' : '') +
              '</div>';
          }).join('') + '</div>' : '<div class="muted tiny" style="padding:0 4px">' + T('没有规则') + '</div>');
      }).catch(function (e) { host.innerHTML = fail(errText(e)); });
    });
  }

  /* ============================================================
   * 六、分支 / 标签的增删（Git Data refs）
   * ============================================================ */

  /** 读某个 ref 的头提交 sha；分支走 branches 接口（自带 sha），标签走 tags 接口 */
  function headSha(full, name, isTag) {
    if (isTag) {
      return window.API.get('/repos/' + full + '/git/ref/tags/' + encodeURIComponent(name), null, { cache: 0 })
        .then(function (r) {
          var obj = r.data && r.data.object;
          if (obj && obj.type === 'tag' && obj.sha) {
            /* 附注标签指向 tag 对象，要再解一层才是 commit */
            return window.API.get('/repos/' + full + '/git/tags/' + obj.sha, null, { cache: 0 })
              .then(function (t) { return (t.data && t.data.object && t.data.object.sha) || obj.sha; })
              .catch(function () { return obj.sha; });
          }
          return (obj && obj.sha) || null;
        });
    }
    return window.API.get('/repos/' + full + '/branches/' + encodeURIComponent(name), null, { cache: 0 })
      .then(function (r) { return r.data && r.data.commit && r.data.commit.sha; });
  }

  /*  弹层现在是分层的（见 ui.js 的 sheet()）：确认框 / 新建框叠在本面板上面，
   *  关掉上层时面板原样回来（DOM 一直活着，滚动位置也在），所以下面增删成功后
   *  直接 paint() 刷这一层就行，不需要「重开面板」，更不会先退回仓库页。 */
  function refsManage(repo) {
    var full = repo.full_name;
    var can = canPush(repo);
    sheet(T('分支与标签管理'), '<div id="rf-body">' + window.UI.skeleton(3) + '</div>', function (body) {
      var host = body.querySelector('#rf-body');
      var tab = 'branches';

      function paint() {
        host.innerHTML = '<div class="rowflex" style="gap:8px;margin-bottom:10px">' +
          '<button class="btn ' + (tab === 'branches' ? 'primary' : '') + ' grow" data-t="branches">' + T('分支') + '</button>' +
          '<button class="btn ' + (tab === 'tags' ? 'primary' : '') + ' grow" data-t="tags">' + T('标签') + '</button>' +
          '</div>' +
          (can ? '<button class="btn block mt8" id="rf-new">' + window.icon('plus', 15) +
            ' ' + (tab === 'branches' ? T('新建分支') : T('新建标签')) + '</button>' : '') +
          '<div id="rf-list" class="mt12">' + window.UI.skeleton(3) + '</div>';

        window.UI.$$('[data-t]', host).forEach(function (b) {
          b.onclick = function () { tab = b.getAttribute('data-t'); paint(); };
        });
        var nb = host.querySelector('#rf-new');
        if (nb) nb.onclick = function () { createRef(repo, tab, paint); };

        var ep = tab === 'branches' ? '/branches' : '/tags';
        window.API.get('/repos/' + full + ep, { per_page: 100 }, { cache: 0 }).then(function (r) {
          var list = r.data || [];
          var box = host.querySelector('#rf-list');
          if (!box) return;
          if (!list.length) {
            box.innerHTML = '<div class="muted tiny">' + T('还没有任何') + (tab === 'branches' ? T('分支') : T('标签')) + '</div>';
            return;
          }
          box.innerHTML = '<div class="card" style="padding:6px">' + list.map(function (x) {
            var name = x.name;
            var sha = (x.commit && x.commit.sha) || '';
            return '<div class="list-row" style="cursor:default">' +
              window.icon(tab === 'branches' ? 'git-branch' : 'tag', 15) +
              '<span class="row-main"><span class="row-title mono">' + esc(name) + '</span>' +
              '<span class="row-desc mono tiny">' + esc(sha.slice(0, 7)) + '</span></span>' +
              '<span class="icon-btn" data-del="' + esc(name) + '" role="button" aria-label="' + T('删除') + '">' +
              window.icon('trash', 15) + '</span></div>';
          }).join('') + '</div>';

          window.UI.$$('[data-del]', box).forEach(function (b) {
            b.onclick = function (e) {
              e.stopPropagation();
              var name = b.getAttribute('data-del');
              if (!can) return window.UI.toast(T('没有写权限'));
              window.UI.confirm(T('删除') + (tab === 'branches' ? T('分支') : T('标签')),
                T('将删除 ') + name + T('。这一步不可撤销（分支上的提交会变成不可达，除非记得 SHA）。'),
                T('删除'), true).then(function (ok) {
                if (!ok) return;
                window.UI.loading(true);
                window.API.del('/repos/' + full + '/git/refs/' + (tab === 'branches' ? 'heads/' : 'tags/') + encodeURIComponent(name))
                  .then(function () {
                    window.UI.loading(false);
                    window.UI.toastOk(T('已删除'));
                    /* 确认框那层已经关了，本面板还在 DOM 里，直接刷这一层 */
                    paint();
                  }).catch(function (err) {
                    window.UI.loading(false);
                    window.UI.toast(T('删除失败：') + errText(err));
                    paint();
                  });
              });
            };
          });
        }).catch(function (e) {
          var box = host.querySelector('#rf-list');
          if (box) box.innerHTML = fail(errText(e));
        });
      }
      paint();
    });
  }

  function createRef(repo, kind, after) {
    var full = repo.full_name;
    var isTag = kind === 'tags';
    sheet(isTag ? T('新建标签') : T('新建分支'), '', function (body) {
      body.innerHTML =
        UI.field({ label: isTag ? T('标签名') : T('分支名'),
        control: UI.input({ id: 'nr-name', mono: 1, autocomplete: 'off',
          placeholder: isTag ? 'v1.0.0' : 'feature/login' }) }) +
        '<div class="field"><label>' + T('从哪个引用开始') + '</label>' +
        UI.input({ id: 'nr-from', mono: 1, value: repo.default_branch || 'main', autocomplete: 'off' }) +
        '<div class="hint">' + T('可以是分支名、标签名或提交 SHA；留空表示默认分支。') + '</div></div>' +
        '<button class="btn primary block mt12" id="nr-go">' + T('创建') + '</button>';

      body.querySelector('#nr-go').onclick = function () {
        var name = (body.querySelector('#nr-name').value || '').trim();
        var from = (body.querySelector('#nr-from').value || '').trim() || repo.default_branch;
        if (!name) return window.UI.toast(T('名字不能为空'));
        if (/\s/.test(name)) return window.UI.toast(T('名字里不能有空格'));
        window.UI.loading(true);
        headSha(full, from, false)
          .catch(function () { return headSha(full, from, true); })
          .then(function (sha) {
            if (!sha) throw new Error(T('找不到这个引用'));
            return window.API.post('/repos/' + full + '/git/refs', {
              ref: (isTag ? 'refs/tags/' : 'refs/heads/') + name,
              sha: sha
            });
          })
          .then(function () {
            window.UI.loading(false);
            window.UI.toastOk(T('创建成功'));
            /* 关掉本层 → 回到下面的「分支与标签管理」面板，再让它刷新列表 */
            window.UI.closeSheet();
            if (after) after();
          })
          .catch(function (e) {
            window.UI.loading(false);
            var m = (e && e.status === 422) ? T('这个名字已经存在，或引用不合法') : errText(e);
            window.UI.toast(T('创建失败：') + m);
          });
      };
    }, true);
  }

  /* ============================================================
   * 七、用户动态
   * ============================================================ */

  function eventText(e) {
    var t = e.type || '';
    var repo = (e.repo && e.repo.name) || '';
    var p = e.payload || {};
    switch (t) {
      case 'PushEvent': {
        /* 官方事件接口的 payload 现在只剩 ref/head/before（没有 size、没有 commits），
           拿不到具体条数。以前这里会退成「推送了 0 个提交」——同样是假信息，
           只是没像首页那样写成 undefined。没数字就不写数字。 */
        var n = 0;
        if (typeof p.size === 'number' && isFinite(p.size) && p.size > 0) n = p.size;
        else if (typeof p.distinct_size === 'number' && isFinite(p.distinct_size) && p.distinct_size > 0) n = p.distinct_size;
        else if (p.commits && p.commits.length) n = p.commits.length;
        return {
          icon: 'git-commit',
          title: n ? T('推送了 ') + n + T(' 个提交') : T('推送了新提交'),
          sub: repo
        };
      }
      case 'WatchEvent': return { icon: 'star', title: T('Star 了一个仓库'), sub: repo };
      case 'ForkEvent': return { icon: 'repo-forked', title: T('Fork 了一个仓库'), sub: repo };
      case 'CreateEvent': return { icon: 'plus', title: T('创建了 ') + (p.ref_type || '') + (p.ref ? ' ' + p.ref : ''), sub: repo };
      case 'DeleteEvent': return { icon: 'trash', title: T('删除了 ') + (p.ref_type || '') + ' ' + (p.ref || ''), sub: repo };
      case 'IssuesEvent': return { icon: 'issue-opened', title: T('议题：') + (p.action || ''), sub: repo };
      case 'PullRequestEvent': return { icon: 'git-pull-request', title: T('合并请求：') + (p.action || ''), sub: repo };
      case 'IssueCommentEvent': return { icon: 'comment', title: T('评论了议题'), sub: repo };
      case 'ReleaseEvent': return { icon: 'tag', title: T('发布了版本 ') + ((p.release && p.release.tag_name) || ''), sub: repo };
      case 'PublicEvent': return { icon: 'globe', title: T('把仓库设为公开'), sub: repo };
      default: return { icon: 'pulse', title: t.replace(/Event$/, ''), sub: repo };
    }
  }

  /**
   * 一条动态落到哪个站内页面。
   *
   * 以前只有「点进去看仓库」一条路 —— 明明写的是「开了议题 #12」，
   * 点开还是仓库首页，得自己再找一遍。这里按事件类型给出目标路由。
   * 认不出来的就回仓库页，绝不空点。
   */
  function feedTarget(e) {
    var pl = e.payload || {};
    var repo = (e.repo && e.repo.name) || '';
    if (!repo) return '';
    var base = '/' + repo;
    switch (e.type) {
      case 'IssuesEvent':
      case 'IssueCommentEvent':
        return pl.issue && pl.issue.number ? base + '/issues/' + pl.issue.number : base;
      case 'PullRequestEvent':
      case 'PullRequestReviewEvent':
      case 'PullRequestReviewCommentEvent':
        return pl.pull_request && pl.pull_request.number ? base + '/pull/' + pl.pull_request.number : base;
      case 'PushEvent': {
        var cs = pl.commits || [];
        var last = cs[cs.length - 1];
        return last && last.sha ? base + '/commit/' + last.sha : base;
      }
      case 'CommitCommentEvent':
        return pl.commit_id ? base + '/commit/' + pl.commit_id : base;
      case 'ReleaseEvent':
        return pl.release && pl.release.tag_name ? base + '/releases?tag=' + encodeURIComponent(pl.release.tag_name) : base + '/releases';
      case 'CreateEvent':
        if (pl.ref_type === 'tag' && pl.ref) return base + '/releases?tag=' + encodeURIComponent(pl.ref);
        return base;
      case 'ForkEvent':
        return pl.forkee && pl.forkee.full_name ? '/' + pl.forkee.full_name : base;
      default:
        return base;
    }
  }

  function events(login) {
    var who = login || (window.Session.user && window.Session.user.login) || '';
    if (!who) return window.UI.toast(T('请先登录'));
    sheet(T('最近动态') + ' · ' + who, '<div id="ev-body">' + window.UI.skeleton(4) + '</div>', function (body) {
      var host = body.querySelector('#ev-body');
      window.API.get('/users/' + encodeURIComponent(who) + '/events/public', { per_page: 50 },
        { cache: 120000 }).then(function (r) {
        var list = r.data || [];
        if (!list.length) {
          host.innerHTML = window.UI.empty('pulse', T('暂无公开动态'), T('推送、Star、开议题这些动作会出现在这里'));
          return;
        }
        host.innerHTML = '<div class="card" style="padding:6px">' + list.map(function (e) {
          var x = eventText(e);
          var t = ago(e.created_at);
          return '<button class="list-row" data-repo="' + esc(x.sub) + '" data-path="' + esc(feedTarget(e)) + '">' +
            '<span style="flex:none;margin-top:2px">' + window.icon(x.icon, 16) + '</span>' +
            '<span class="row-main"><span class="row-title">' + esc(x.title) + '</span>' +
            '<span class="row-desc mono tiny">' + esc(x.sub) + '</span>' +
            '<span class="row-meta"><span>' + esc(t) + '</span></span></span></button>';
        }).join('') + '</div>';
        window.UI.$$('[data-repo]', host).forEach(function (b) {
          b.onclick = function () {
            /* 优先按事件类型进具体对象（议题 / PR / 提交 / 发布 / Fork 出的仓库），
               只有推不出目标时才退回仓库页 */
            var path = b.getAttribute('data-path');
            if (path) { window.Router.go(path); return; }
            var rp = b.getAttribute('data-repo');
            if (rp && rp.indexOf('/') > 0) window.Router.go('/' + rp);
          };
        });
      }).catch(function (e) { host.innerHTML = fail(errText(e)); });
    });
  }

  /* ============================================================
   * 八、提交状态（旧式 statuses + 新版 check-runs 合并展示）
   * ============================================================ */

  /** 列表头部那枚小徽标：只查一次 HEAD，不按行查（那是 N 次请求） */
  function headBadge(repo, ref) {
    var full = repo.full_name;
    ref = ref || repo.default_branch || 'main';
    return window.API.get('/repos/' + full + '/commits/' + encodeURIComponent(ref) + '/status',
      null, { cache: 60000 }).then(function (r) {
      var d = r.data || {};
      var st = d.state || '';
      if (!st) return '';
      var color = st === 'success' ? 'var(--success)' : st === 'failure' ? 'var(--danger)' : st === 'pending' ? 'var(--attention)' : 'var(--fg-muted)';
      var label = st === 'success' ? T('全部检查通过') : st === 'failure' ? T('有检查失败') : st === 'pending' ? T('检查进行中') : st;
      return '<span class="row-meta" style="color:' + color + '">' + window.icon('check-circle-fill', 13) +
        ' <span class="tiny">' + esc(label) + '</span></span>';
    }).catch(function () { return ''; });
  }

  /** 提交详情里的完整状态块：statuses（旧式）+ check-runs（Actions 等） */
  function commitStatusBlock(full, sha) {
    return Promise.all([
      window.API.get('/repos/' + full + '/commits/' + sha + '/statuses', { per_page: 100 }, { cache: 60000 })
        .catch(function () { return { data: [] }; }),
      window.API.get('/repos/' + full + '/commits/' + sha + '/check-runs', { per_page: 100 }, { cache: 60000 })
        .catch(function () { return { data: { check_runs: [] } }; })
    ]).then(function (rs) {
      var sts = rs[0].data || [];
      var checks = (rs[1].data && rs[1].data.check_runs) || [];
      if (!sts.length && !checks.length) return '';
      var row = function (name, state, url, desc) {
        var ok = /success|passed|neutral|skipped/i.test(state);
        var bad = /failure|error|timed_out|cancelled|action_required/i.test(state);
        var color = ok ? 'var(--success)' : bad ? 'var(--danger)' : 'var(--attention)';
        return '<div class="rowflex" style="padding:8px 0;border-bottom:1px solid var(--border-muted)">' +
          '<span style="color:' + color + ';flex:none;margin-right:8px">' +
          window.icon(ok ? 'check-circle-fill' : bad ? 'x-circle-fill' : 'dot-fill', 14) + '</span>' +
          '<span class="grow"><span class="tiny">' + esc(name) + '</span>' +
          (desc ? '<div class="muted tiny">' + esc(desc) + '</div>' : '') + '</span>' +
          '<span class="mono tiny" style="margin-left:8px">' + esc(state || '') + '</span></div>';
      };
      return '<div class="section-title">' + window.icon('verified', 14) + T(' 提交状态') + '</div>' +
        '<div class="card" style="padding:6px 14px">' +
        checks.map(function (c) { return row(c.name || '', c.conclusion || c.status || '', c.html_url, c.output && c.output.title); }).join('') +
        sts.map(function (s) { return row(s.context || '', s.state || '', s.target_url, s.description); }).join('') +
        '</div>';
    });
  }

  window.RepoTools = {
    traffic: traffic,
    stats: stats,
    community: community,
    pages: pages,
    protection: protectionList,
    refsManage: refsManage,
    events: events,
    headBadge: headBadge,
    commitStatusBlock: commitStatusBlock
  };
})();

/* 仓库级「仅发布」订阅偏好（WatchRel）已随「仅发布」档位一起移除：
   服务端只有订阅 / 忽略两种状态，本机偏好 + 通知页前端过滤凑出来的第三档
   与真实行为（邮件、推送仍按全部活动）对不上，界面上不该再出现。 */

