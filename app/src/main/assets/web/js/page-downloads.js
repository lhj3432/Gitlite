/* ============================================================
 * page-downloads.js — 下载管理页
 *
 * 右上角「下载」图标进来的页面。以前下载只有一个顶部悬浮小条，下完了
 * 文件去了哪、失败了怎么办，全都没下文。这里集中管理：
 *
 *   - 进行中：进度、速度、走的哪条通道，可一键取消
 *   - 历史：最近 30 条，成功可打开/删除，失败可重试
 *
 * 数据都来自原生层：downloadStatus()（进行中）/ downloadHistory()（历史）
 * / downloadAction()（取消、打开、删除、重试、清空）。
 * ============================================================ */
(function () {
  'use strict';
  var U = window.Util, UI = window.UI, P = (window.Pages = window.Pages || {});
  var NB = window.NativeBridge;

  if (!(NB && typeof NB.downloadStatus === 'function')) {
    /* 没有原生层（浏览器 Demo）就不注册这个页面，点右上角图标进来给个说明 */
    P.downloads = {
      title: function () { return window.I18n.t('下载管理'); },
      render: function (ctx, host) {
        host.innerHTML = U.h`<div class="dl-empty">${U.raw(window.icon('download', 40))}
          <p>${window.I18n.t('当前环境没有原生下载能力')}</p></div>`;
      }
    };
    return;
  }

  /*
    ═══ 下载偏慢时的建议条 ═══

    原生层盯着速度：30 秒窗口内平均低于 100KB/s、10 分钟里累计 3 次，
    就调 window.DlAdvice.show() 提醒一次（参数沿用 komi-store 的取值）。

    为什么要有这一层：换道是**静默**的。用户只看到进度条一直在爬，
    不知道软件已经在后台换了好几条通道，更不知道可以自己挑一条。
    这里把那件事说出来，并给一个直达通道面板的按钮。

    只提醒一次（原生侧有 10 分钟静默），点「不再提示」后永久不再问。
  */
  var adviceOn = false;
  /* 「不再提示」以前靠原生 dismissSlowAdvice 记着；该原生方法随死代码清理被删，
     现在改成写设置项，重启后依然生效（原生侧只负责判定「慢」，不再管记忆）。 */
  var adviceMuted = false;
  try { adviceMuted = !!(NB.getPref && String(NB.getPref('dl_advice_off') || '') === '1'); } catch (e) {
 }

  window.DlAdvice = {
    show: function () {
      if (adviceMuted) return;
      adviceOn = true;
      try {
        UI.toast(window.I18n.t("下载偏慢，可在「下载通道」里挑一条更快的"));
      } catch (e) {
     }
      /* 人正好在下载管理页：就地插一条，不用等下次 render */
      try {
        var box = document.getElementById('dl-page');
        if (box && !document.getElementById('dl-advice')) insertAdvice(box);
      } catch (e) {
     }
    },
    banner: function () { return (adviceOn && !adviceMuted) ? adviceHtml() : ''; }
  };

  /* 这里以前把 `</span>` 写进了翻译键（t("面板里能看到每条的实时速度。</span>")）：
     英文包里没有那个闭合标签，版面就塌了。模板用 h`` 之后标签在代码里、
     文案只放文案，这类错法从结构上就不成立了。 */
  function adviceHtml() {
    var T = window.I18n.t;
    return U.h`<div class="list dl-advice" id="dl-advice">
      <div class="dl-advice-in">
        <span class="dl-advice-ico">${U.raw(window.icon('alert', 16))}</span>
        <span class="row-main">
          <span class="row-title">${T('下载偏慢')}</span>
          <span class="row-desc">${T('软件已自动换过几次通道。可以自己挑一条 —— 面板里能看到每条的实时速度。')}</span>
        </span>
      </div>
      <div class="dl-advice-acts">
        <button class="dl-advice-btn primary" id="dl-advice-go">${T('去挑选')}</button>
        <button class="dl-advice-btn" id="dl-advice-off">${T('不再提示')}</button>
      </div>
    </div>`;
  }

  function insertAdvice(box) {
    var wrap = document.createElement('div');
    wrap.innerHTML = adviceHtml();
    var el = wrap.firstChild;
    /* 插在最前面：一进页面就看得到，不用滚 */
    box.insertBefore(el, box.firstChild);
    bindAdvice(el);
  }

  function bindAdvice(box) {
    var go = document.getElementById('dl-advice-go');
    var off = document.getElementById('dl-advice-off');
    if (go && window.App && typeof window.App.openChannelPicker === 'function') {
      go.onclick = function () { window.App.openChannelPicker(); };
    }
    if (off) {
      off.onclick = function () {
        try { NB.setPref && NB.setPref('dl_advice_off', '1'); } catch (e) {
     }
        adviceMuted = true;
        adviceOn = false;
        var el = document.getElementById('dl-advice');
        if (el && el.parentNode) el.parentNode.removeChild(el);
      };
    }
  }

  var STATUS_PAUSED = 4, STATUS_SUCCESSFUL = 8, STATUS_FAILED = 16;
  var timer = null;
  var lastActive = -1;   // 上一轮进行中数量：一旦归零就刷新历史（刚有任务收尾了）

  function fmtTime(ts) {
    var d = new Date(ts);
    if (isNaN(d)) return '';
    var hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    var today = new Date();
    var sameDay = d.getFullYear() === today.getFullYear() &&
      d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
    if (sameDay) return window.tf('今天 {t}', { t: hm });
    var y = new Date(today.getTime() - 86400000);
    if (d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate())
      return window.tf('昨天 {t}', { t: hm });
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0') + ' ' + hm;
  }

  function act(payload) {
    try { NB.downloadAction(JSON.stringify(payload)); } catch (e) {
     }
  }

  /* ---------------- 进行中 ---------------- */

  function activeRow(t) {
    var total = Number(t.total) || 0;
    var sofar = Number(t.sofar) || 0;
    var pct = total > 0 ? Math.max(0, Math.min(100, Math.round(sofar * 100 / total))) : null;
    var desc;
    if (total <= 0 && sofar <= 0) {
      /* 还没有任何字节、也不知道多大：这一行是「刚发车 / 正在建连」。
         以前这里显示 `0 B` —— 看着像「下了但没数据」，用户会以为卡死了。
         说清在连接，比报一个 0 更准确。 */
      desc = window.I18n.t('正在连接…');
    } else if (pct == null) {
      /* 已经在下，但服务端没给总长：只报已下载量，进度条走不确定态 */
      desc = U.bytes(sofar);
    } else {
      desc = pct + '% · ' + U.bytes(sofar) + ' / ' + U.bytes(total);
    }
    /* 实时速度：原生每拍喂一次累计字节算出来的（不是全程平均），
       原生没给（旧任务 / 刚发车还没采到样）就整段不显示，不占位不显示假数字。 */
    var sp = U.speed(t.speed);
    if (sp) desc += ' · ' + sp;
    /* 通道名（「云析通道」「加速4」「自建通道 1」）。原生侧保证给的是名字，
       万一是旧任务留下的地址（老存档里的兜底值），宁可不显示，
       也别在列表里甩一行 https://… 让用户猜这是哪条路。 */
    if (t.ch && !/^https?:\/\//i.test(t.ch)) desc += ' · ' + t.ch;
    var paused = t.status === STATUS_PAUSED;
    var failed = t.status === STATUS_FAILED;
    if (paused) desc += window.I18n.t(" · 等待网络");
    if (failed) desc += window.I18n.t(" · 失败");
    /* 零字节失败之后不立刻跳通道，而是在这条通道上把「连接超时」等满 ——
       让用户看见这段等待，而不是以为程序卡了 */
    if (t.wait) desc += window.I18n.t(" · 等连接超时");
    /* 只有还剩别的通道时才给「更换通道」——没有下一条的按钮点了也没用 */
    var swBtn = t.sw ? '<span class="row-act" data-switch="' + t.id + '" title="' +
      window.I18n.t('更换通道') + '">' + window.icon('sync', 16) + '</span>' : '';
    return U.h`<div class="list-row dl-row-in" data-id="${t.id}">
      <span class="row-main">
        <span class="row-title mono tiny">${t.name || window.I18n.t('下载中')}</span>
        <span class="row-desc">${desc}</span>
        <div class="dlh-track"><div class="dlh-fill${pct == null ? ' indeterminate' : ''}" style="width:${pct == null ? 30 : pct}%"></div></div>
      </span>
      <span class="row-acts">${U.raw(swBtn)}<span class="row-act" data-cancel="${t.id}" title="${window.I18n.t('取消下载')}">${U.raw(window.icon('x', 16))}</span></span>
    </div>`;
  }

  function renderActive(list) {
    var box = document.getElementById('dl-active');
    var sec = document.getElementById('dl-active-sec');
    if (!box || !sec) return;
    if (!list.length) {
      sec.hidden = true;
      box.innerHTML = '';
      return;
    }
    sec.hidden = false;
    var label = sec.querySelector('.dl-count');
    if (label) label.textContent = '(' + list.length + ')';
    box.innerHTML = list.map(activeRow).join('');
    UI.$$('[data-switch]', box).forEach(function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        act({ action: 'switch', id: Number(b.getAttribute('data-switch')) });
      };
    });
    UI.$$('[data-cancel]', box).forEach(function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        act({ action: 'cancel', id: Number(b.getAttribute('data-cancel')) });
      };
    });
  }

  /* ---------------- 历史 ---------------- */

  function histRow(r) {
    var ok = !!r.ok;
    var bits = [];
    if (r.bytes > 0) bits.push(U.bytes(r.bytes));
    bits.push(fmtTime(r.time));
    bits.push(ok ? window.I18n.t('已完成') : window.I18n.t('失败'));
    var name = U.esc(r.name || '');
    /* dlId 是 DownloadManager 的下载 id。原生层「删除」要靠它定位真实文件 ——
     * 光有文件名的话，Android 10+ 分区存储下拼出来的路径删不到东西。 */
    var dlId = r.dlId > 0 ? Number(r.dlId) : 0;
    /*
      确切落盘位置（content:// URI 或绝对路径）。

      原生层下载完成时记下来的真实位置（见 JsBridge.queryFinalUri）。
      打开 / 删除都优先用它 —— 不用再拿文件名去拼路径猜文件在哪，
      也就不会「明明在却说不在」「删了同名文件」。
      老记录没有这个字段（空串），原生层会退回原来的按名定位。
    */
    var uri = U.esc(r.uri || '');
    /* sub 是老版本留下的来源标记，现在子目录早已压平，只作历史记录归档用，
     * 不再影响落盘位置；留着是为了旧记录还能照原样显示/重试。 */
    var sub = U.esc(r.sub || '');
    var T = window.I18n.t;
    var acts = ok
      ? U.h`<span class="row-act" data-open="${r.name || ''}" data-id="${dlId}" data-uri="${r.uri || ''}" data-sub="${r.sub || ''}" title="${T('打开')}">${T('打开')}</span>`
      : U.h`<span class="row-act" data-retry="${r.name || ''}" title="${T('重新下载')}">${T('重试')}</span>`;
    acts += U.h`<span class="row-act danger" data-del="${r.name || ''}" data-id="${dlId}" data-uri="${r.uri || ''}" data-sub="${r.sub || ''}" title="${T('删除')}">${U.raw(window.icon('trash', 15))}</span>`;
    /* 重试需要原始地址，放在 data 里（JSON 整体转义进隐藏节点） */
    return U.h`<div class="list-row" data-rec>
      <span class="row-main">
        <span class="row-title mono tiny">${r.name || ''}</span>
        <span class="row-desc">${bits.join(' · ')}</span>
      </span>
      <span class="row-acts">${U.raw(acts)}</span>
      <span class="dl-meta" hidden>${JSON.stringify({ action: 'retry', name: r.name, url: r.url || '', install: !!r.install, sha: r.sha || '' })}</span>
    </div>`;
  }

  function bindHistory(host) {
    UI.$$('[data-open]', host).forEach(function (b) {
      b.onclick = function () {
        act({
          action: 'open', name: b.getAttribute('data-open'),
          uri: b.getAttribute('data-uri') || '',
          sub: b.getAttribute('data-sub') || ''
        });
      };
    });
    UI.$$('[data-del]', host).forEach(function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        delHistory(b.getAttribute('data-del'), Number(b.getAttribute('data-id') || 0),
          b.getAttribute('data-uri') || '', b.getAttribute('data-sub') || '');
      };
    });
    UI.$$('[data-retry]', host).forEach(function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        var row = b.closest('[data-rec]');
        var meta = row ? row.querySelector('.dl-meta') : null;
        var name = b.getAttribute('data-retry');
        var payload = { action: 'retry', name: name };
        try {
          var m = meta ? JSON.parse(meta.textContent) : {};
          payload.url = m.url || '';
          payload.install = !!m.install;
          payload.sha = m.sha || '';
        } catch (e) {
     }
        if (!payload.url) { UI.toast(window.I18n.t("这条记录没有下载地址，无法重试")); return; }
        act(payload);
        UI.toast(window.tf('重新下载 {name}', { name: name }));
        setTimeout(refreshHistory, 300);
      };
    });
  }

  /* 删一条历史记录：给一张两项的列表，各说各的，没有多余解释。
     · 「只删记录」—— 这条记录清掉，文件留在下载目录；记录一删，App 里就再没有
       打开 / 删除这个文件的入口了，所以文案本身就写明白「文件留在下载目录」；
     · 「记录和文件一起删」—— 两样都删，用 danger 色标出来；
     · 右上角 ✕ 与点遮罩 —— 什么也不做，面板关掉就算。 */
  function delHistory(name, id, uri, sub) {
    var say = function (purgeFile) {
      act({ action: 'delete', name: name, dlId: id, uri: uri, sub: sub, purgeFile: purgeFile });
      setTimeout(refreshHistory, 400);
    };
    UI.menu(window.I18n.t('删除下载记录'), [
      { icon: 'file', label: window.I18n.t('只删记录，文件留在下载目录'), key: 'rec' },
      { icon: 'trash', label: window.I18n.t('记录和文件一起删'), key: 'all', danger: 1 }
    ]).then(function (k) {
      if (k === 'rec') say(false);
      else if (k === 'all') say(true);
    });
  }

  function renderHistory(raw) {
    var box = document.getElementById('dl-history');
    var sec = document.getElementById('dl-hist-sec');
    if (!box || !sec) return;
    var list;
    try { list = JSON.parse(raw || '[]'); }
    catch (e) {
     list = []; }
    if (!list.length) {
      sec.hidden = true;
      box.innerHTML = '';
      return;
    }
    sec.hidden = false;
    var label = sec.querySelector('.dl-count');
    if (label) label.textContent = '(' + list.length + ')';
    box.innerHTML = list.map(histRow).join('');
    bindHistory(box);
  }

  function refreshHistory() {
    var raw = NB.downloadHistory();
    lastHistRaw = raw;
    renderHistory(raw);
  }

  /* 清空下载记录：给两个选项。

     以前只有“清记录、留文件”一条路，理由是“清列表”
     和“删文件”是两回事。真用起来是个坑：记录一清，
     那些文件在 App 里就再也找不到了 —— 没有记录，
     也就没有“删除”这个入口，它们变成谁也管不了的孤儿。

     所以把选择交给用户，并把“连文件一起删”放第一位
     —— 大多数人点“清空”就是想清干净。 */
  function clearHistory() {
    UI.menu(window.I18n.t("清空下载记录"), [
      { icon: 'trash', label: window.I18n.t("清空记录并删除文件"), key: 'purge' },
      { icon: 'clock', label: window.I18n.t("只清记录，保留文件"), key: 'keep' }
    ]).then(function (k) {
      if (!k) return;
      act({ action: 'clear', purgeFiles: k === 'purge' });
      setTimeout(refreshHistory, 400);
    });
  }

  /* ---------------- 轮询 ---------------- */

  var lastHistRaw = null;   // 原始串比对：有变化才重渲染，避免每 800ms 重建 DOM

  function tick() {
    var page = document.getElementById('dl-page');
    if (!page) { stop(); return; }        // 已经离开这个页面
    var list;
    try { list = JSON.parse(NB.downloadStatus() || '[]'); }
    catch (e) {
     list = []; }
    /* 终态任务不进「进行中」列表：收尾（写历史/弹安装）是原生的事，
     * 这里一旦看到终态就当它不存在，避免完成后还挂在列表里。 */
    list = list.filter(function (t) {
      return t.status !== STATUS_SUCCESSFUL && t.status !== STATUS_FAILED;
    });
    renderActive(list);
    if (lastActive > 0 && !list.length) refreshHistory();   // 刚有任务收尾
    lastActive = list.length;
    var raw = NB.downloadHistory();
    if (raw !== lastHistRaw) { lastHistRaw = raw; renderHistory(raw); }
  }

  function start() {
    if (timer) return;
    /* 1 秒一拍：速度要「实时」，800ms 那一档看着还是一格一格跳，
       而这个页面只在打开时跑，多 200ms 的查询开销可以忽略。 */
    timer = setInterval(tick, 1000);
    tick();
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    lastActive = -1;
  }

  /* ---------------- 页面 ---------------- */

  P.downloads = {
    title: function () { return window.I18n.t('下载管理'); },
    render: function (ctx, host) {
      var T = window.I18n.t;
      /* 旧代码里 `</div>` 也曾被写进翻译键，和上面建议条是同一个毛病。 */
      host.innerHTML = U.h`<div class="dl-page" id="dl-page">
        <div class="section-title" id="dl-active-sec" hidden>${U.raw(window.icon('download', 14))}
          ${T('进行中')}<span class="dl-count dl-sub"></span></div>
        <div class="list" id="dl-active"></div>
        <div class="section-title" id="dl-hist-sec" hidden>${U.raw(window.icon('clock', 14))}
          ${T('历史记录')}<span class="dl-count dl-sub"></span>
          <button class="dl-clear" id="dl-clear">${T('清空记录')}</button></div>
        <div class="list" id="dl-history"></div>
        <!-- 通道测速与清单都不在本页：右键顶栏那枚脉冲图标直接进「下载通道管理」，
             清单上方一行是测速，按钮组里是新增 / 恢复默认 / 下载设置。 -->
        <div class="dl-note">${T('下载的文件都保存到设置里的下载目录（默认 Download/GitLite/），不再按来源分子文件夹。')}${T('公开资源会按你添加的通道依次尝试，太慢或失败自动换下一条；没加通道就走直连。')}</div>
      </div>`;

      /* 原生层判定「慢」过就把建议条插在最前面 */
      var page = UI.$('#dl-page', host);
      if (page && adviceOn) insertAdvice(page);

      var clear = UI.$('#dl-clear', host);
      if (clear) clear.onclick = clearHistory;

      /* 右上角脉冲按钮：兜底挂一次 —— 路由可能先 setActions 再 render，
         也可能反过来，两头都调才稳。appendChannelAction 内部有防重复，
         且只在 /downloads 生效，重复调用没有副作用。 */
      if (window.App && typeof window.App.appendChannelAction === 'function') {
        window.App.appendChannelAction();
      }

      refreshHistory();
      lastActive = -1;
      start();
    }
  };
})();
