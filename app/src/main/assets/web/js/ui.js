/* ============================================================
 * ui.js — 通用界面组件：提示、弹层、骨架屏、复用片段
 * ============================================================ */
(function () {
  'use strict';
  var U = window.Util;

  var UI = {
    /* ---------- 基础 ---------- */
    $: function (sel, root) { return (root || document).querySelector(sel); },
    $$: function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); },
    el: function (html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; },

    go: function (path) { window.Router.go(path); },

    haptic: function () {
      try { window.NativeBridge.haptic(); } catch (e) {
    }
    },

    /**
     * 长按绑定：手指或鼠标按住约 500ms 触发 fn，中途移动（滚动）即取消。
     * 返回一个 wasLong() —— 这次按压是不是长按，供调用方在随后的
     * click 里把长按松手带出来的那次误触吞掉。
     *
     * 三个容易被漏掉的细节：
     *  · touchstart 用 passive 且不 preventDefault —— 在这里一拦，
     *    WebView 连后续的 click 都不合成了，条目本身点不动；
     *  · 触发后要在 touchend / contextmenu 里 preventDefault —— 不然
     *    Android 长按默认的文本选择 / 系统菜单会跟着冒出来；
     *  · 绑定的元素顺手关掉 user-select —— 长按选字和长按手势出在同
     *    一根手指上，选了字就没有干净的长按了。
     */
    bindLongPress: function (el, fn, ms) {
      var hold = ms || 500, timer = null, fired = false;
      var start = function () {
        fired = false;
        timer = setTimeout(function () { fired = true; try { fn(); } catch (e) {
    } }, hold);
      };
      var cancel = function () { if (timer) { clearTimeout(timer); timer = null; } };
      try {
        el.style.webkitUserSelect = 'none';
        el.style.userSelect = 'none';
      } catch (e) {
    }
      el.addEventListener('touchstart', start, { passive: true });
      el.addEventListener('touchmove', cancel, { passive: true });
      el.addEventListener('touchend', function (e) { cancel(); if (fired) e.preventDefault(); });
      el.addEventListener('touchcancel', cancel);
      /* 桌面 / 模拟器上的鼠标长按（按住不放）也认 */
      el.addEventListener('mousedown', start);
      el.addEventListener('mouseup', cancel);
      el.addEventListener('mouseleave', cancel);
      /* Android 的长按会带一个 contextmenu 事件（文本选择 / 系统菜单的入口），
       * 在动作按钮上没有值得保留的右键菜单，一律压掉。 */
      el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
      return function () { return fired; };
    },

    /* ---------- 轻提示 ---------- */
    // 轻提示一律贴在底部正中间，两三秒自动消失；#toast-root 是 pointer-events:none，
    // 所以它冒出来的时候照常能点页面上的东西，不打断操作。
    /* ---------- 提示：全应用唯一的出口 ----------
       toast(msg)                          普通提示，2.4 秒
       toast(msg, 3000)                    老写法：第二个参数是毫秒
       toast(msg, {ms, kind, dedupe})      kind:'ok' 带绿勾；dedupe: 同文案该毫秒内只弹一次
       以前 toast / toastOk / 翻译层自己包的节流是三份几乎一样的代码，
       各自管 DOM、各自 setTimeout；现在只有这一份，参数决定差异。 */
    _toastSeen: Object.create(null),
    toast: function (msg, opts) {
      if (typeof opts === 'number') opts = { ms: opts };
      opts = opts || {};
      msg = String(msg == null ? '' : msg);
      if (!msg) return;
      if (opts.dedupe) {
        var now = Date.now();
        if (now - (UI._toastSeen[msg] || 0) < opts.dedupe) return;
        /* 顺手清账：键是文案，条数本来就有上限，超过 60 条直接重置，
           不让这张表随着「翻译了 N 段」这种带数字的文案一直长下去。 */
        if (Object.keys(UI._toastSeen).length > 60) UI._toastSeen = Object.create(null);
        UI._toastSeen[msg] = now;
      }
      var root = document.getElementById('toast-root');
      if (!root) return;
      var t = document.createElement('div');
      t.className = 'toast' + (opts.kind === 'ok' ? ' toast-ok' : '');
      if (opts.kind === 'ok') {
        var ic = document.createElement('span');
        ic.className = 'toast-ico';
        ic.innerHTML = window.icon('check-circle-fill', 16);
        t.appendChild(ic);
      }
      t.appendChild(document.createTextNode(msg));
      root.appendChild(t);
      setTimeout(function () {
        t.style.transition = 'opacity .2s'; t.style.opacity = '0';
        setTimeout(function () { t.remove(); }, 220);
      }, opts.ms || (opts.kind === 'ok' ? 2600 : 2400));
    },

    /** 兼容旧调用：带对勾的确认提示（已「已保存 / 已复制」这类） */
    toastOk: function (msg, ms) { UI.toast(msg, { ms: ms || 2600, kind: 'ok' }); },

    /* ---------- 加载指示 ---------- */
    loading: function (on) {
      document.getElementById('progress').hidden = !on;
    },

    /* ---------- 过程状态（耗时写操作压住整屏） ----------
     * 删除 / 重命名 / 移动 点下去到回来之间，界面上原来只剩一条细进度条：
     * 用户分不清「我到底点上了没有」，于是再点一次 —— 第二次必然失败
     * （409 / 422），面板还叠得乱七八糟。
     * 这一层同时干两件事：说清正在干什么（文案可随时改），把底下所有
     * 按钮一起挡住（点不到就不会重发）。 */
    busy: function (on, text) {
      var el = document.getElementById('op-busy');
      if (!on) {
        if (!el) return;
        el.style.opacity = '0';
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 140);
        return;
      }
      if (!el) {
        el = document.createElement('div');
        el.id = 'op-busy';
        el.style.cssText = 'position:fixed;inset:0;z-index:260;display:flex;align-items:center;'
          + 'justify-content:center;background:rgba(0,0,0,.34);transition:opacity .14s';
        el.innerHTML = '<div style="display:flex;align-items:center;gap:10px;padding:14px 18px;'
          + 'border-radius:14px;background:var(--surface);color:var(--fg);font-size:14px;'
          + 'box-shadow:0 8px 28px rgba(0,0,0,.35);max-width:80vw">'
          + '<span class="spinner"></span><span class="op-busy-txt"></span></div>';
        document.body.appendChild(el);
      }
      var t = el.querySelector('.op-busy-txt');
      if (t) t.textContent = text || window.I18n.t('处理中…');
    },

    /* ---------- 复制 ---------- */
    copy: function (text, tip) {
      var done = function () { UI.toast(tip || window.I18n.t('已复制')); };
      if (window.NativeBridge && typeof window.NativeBridge.copy === 'function') {
        try { window.NativeBridge.copy(text); done(); return; } catch (e) {
    }
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { UI.fallbackCopy(text, done); });
      } else UI.fallbackCopy(text, done);
    },
    fallbackCopy: function (text, done) {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) {
     UI.toast(window.I18n.t("复制失败")); }
      ta.remove();
    },

    /* ---------- 撑满内容的输入区（就地编辑用） ---------- */
    /** textarea 长到内容那么高，内层不再自己滚 —— 滚动权全部交回 #view，
     *  手势只有一套（以前封着 60vh/70vh：一页刚好填满视口，页面根本滚不动，
     *  顶部那几排就再也滑不上去，编辑区永远只剩半屏）。
     *  CSS 里留了 min-height:100vh —— 短文件也照样能把上面几排顶出屏幕。
     *  返回 fit，输入 / 换行开关后调一次。 */
    fitTextarea: function (ta) {
      var fit = function () {
        ta.style.height = 'auto';
        /* +2：高度按 border-box 给，免得差一像素就冒出内层滚动条 */
        ta.style.height = (ta.scrollHeight + 2) + 'px';
      };
      fit();
      return fit;
    },

    /** 把就地编辑的光标那行滚到可视区三分之一处。
     *  .tabs 是 position:sticky 吸在 #view 顶上的，必须让开它的高度，
     *  否则光标那行正好压在页签底下。 */
    editReveal: function (ta, at) {
      var view = document.getElementById('view');
      if (!view || !ta || !ta.parentNode) return;
      var tabsEl = view.querySelector('.tabs');
      var tabsH = tabsEl ? tabsEl.getBoundingClientRect().height : 0;
      var lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
      var txt = ta.value || '';
      var end = Math.min(at == null ? 0 : at, txt.length);
      var line = 0;
      for (var i = 0; i < end; i++) if (txt.charAt(i) === '\n') line++;
      var viewRect = view.getBoundingClientRect();
      /* ta 在滚动内容里的纵坐标：视口坐标减容器顶，再补回已经滚过的距离 */
      var taTop = ta.getBoundingClientRect().top - viewRect.top + view.scrollTop;
      var usable = view.clientHeight - tabsH;
      var y = taTop + lh * line + 8;
      var max = Math.max(0, view.scrollHeight - view.clientHeight);
      view.scrollTop = Math.max(0, Math.min(max, y - tabsH - usable / 3));
    },

    /* ---------- 底部弹层 ----------
     * 分「层」：面板 → 确认框 → 选择框 可以一层层叠上去，关掉上层就把下层原样还回来。
     *
     * 实现上刻意**只让最上面那一层留在 DOM 里**，下面几层摘下来押在栈上，
     * 返回时原位插回。两个理由：
     *   1. 全仓五十多处 onMount 里都是 document.getElementById('#xxx') /
     *      root.querySelector('.xxx') 这种全局查找，DOM 里若同时存在两层，
     *      查找会命中下层那个同名节点（getId 拿的是文档顺序第一个），
     *      等于逐个调用点都得改 —— 只留一层就不用动任何调用方。
     *   2. 下层 DOM 一直活着：滚动位置、已渲染的列表、挂上去的监听都还在，
     *      回来时立刻是一张现成的面板，不重新请求、也不闪一下。
     * 这就是「删完一个分支还停在面板里，没有先退回仓库页再重开」的关键。
     */
    sheet: function (opt) {
      var root = document.getElementById('sheet-root');
      var stack = root._stack || (root._stack = []);
      var full = opt.full ? ' full' : '';
      // dismissible:false —— 用于「强制更新」这类必须做出选择的弹层：
      // 不渲染关闭按钮，点遮罩与 Esc 都无效，只能点下面的按钮。
      var lock = opt.dismissible === false;
      /* variant:'dialog' —— 居中对话框（确认类）。Miuix 里这是和底部弹层
         并列的另一种浮层：宽随内容，标题在正文上方，没有标题条那条分隔线，
         也没有右上角 ✕（点遮罩等于放弃）。确认框走它，选项菜单还是底部弹层。 */
      var dialog = opt.variant === 'dialog';
      var variantCls = opt.variant ? ' ' + opt.variant : '';

      var layer = document.createElement('div');
      layer.className = 'sheet-layer' + (dialog ? ' sheet-layer-dialog' : '');
      layer.innerHTML = '<div class="sheet-mask"' + (lock ? '' : ' data-close="1"') + '></div>' +
        '<div class="sheet' + full + variantCls + '" role="dialog">' +
        ((!dialog && opt.title !== undefined) ? '<div class="sheet-head">' + (opt.icon ? '<span>' + window.icon(opt.icon, 20) + '</span>' : '') +
          '<h3>' + U.esc(opt.title) + '</h3>' + (lock ? '' : '<button class="icon-btn" data-close="1" aria-label="' + window.I18n.t("关闭") + '">' + window.icon('x', 18) + '</button>') + '</div>' : '') +
        '<div class="sheet-body">' +
          ((dialog && opt.title !== undefined) ? '<div class="dlg-title">' + U.esc(opt.title) + '</div>' : '') +
          (opt.body || '') + '</div>' +
        (opt.foot ? '<div class="sheet-foot">' + opt.foot + '</div>' : '') +
        '</div>';

      /* 把上一层先摘下来（不销毁），腾出 DOM 给这一层 */
      var prevTop = stack[stack.length - 1];
      if (prevTop && prevTop.layer.parentNode) prevTop.layer.parentNode.removeChild(prevTop.layer);
      root.appendChild(layer);
      root.classList.add('show');

      var entry = { layer: layer, lock: lock, close: null };
      stack.push(entry);

      var syncLock = function () {
        var top = stack[stack.length - 1];
        root.dataset.lock = (top && top.lock) ? '1' : '';
      };
      syncLock();

      var close = function () {
        var i = stack.indexOf(entry);
        if (i < 0) return;                       // 已经关过了，重复调用无副作用
        stack.splice(i, 1);
        if (layer.parentNode) layer.parentNode.removeChild(layer);
        document.removeEventListener('keydown', onKey);
        var back = stack[stack.length - 1];
        if (back) {
          /* 回到已经在的那一层：不禁用动画的话会重放一次「从底部升起」，
             看着像又开了一个新弹层，所以这一帧把动画关掉 */
          back.layer.classList.add('no-anim');
          root.appendChild(back.layer);
          requestAnimationFrame(function () {
            requestAnimationFrame(function () { back.layer.classList.remove('no-anim'); });
          });
        } else {
          root.classList.remove('show');
        }
        syncLock();
        if (opt.onClose) opt.onClose();
      };
      entry.close = close;

      var onKey = function (e) {
        // 只有最上面那层响应 Esc，否则一次按键会把下面几层一起关掉
        if (stack[stack.length - 1] !== entry) return;
        if (!lock && e.key === 'Escape') close();
      };
      document.addEventListener('keydown', onKey);

      /* 关闭元素用一次委托搞定：每层都换绑 root.onclick 的话，
         下层被还原时它的 ✕ 会落到上层那个已经失效的 handler 上，点不动 */
      if (!root._delegated) {
        root._delegated = true;
        root.addEventListener('click', function (e) {
          var top = root._stack && root._stack[root._stack.length - 1];
          if (!top) return;
          var el = e.target && e.target.closest ? e.target.closest('[data-close]') : null;
          if (!el || !top.layer.contains(el)) return;
          e.stopPropagation();
          top.close();
        });
      }

      root._close = function () {
        var top = stack[stack.length - 1];
        if (top) top.close();
      };

      if (opt.onMount) opt.onMount(layer.querySelector('.sheet-body'), close);
      return close;
    },
    /** 关掉最上面那一层（等于一次返回键） */
    closeSheet: function () {
      var root = document.getElementById('sheet-root');
      // 不可关闭的弹层（如强制更新）不响应统一关闭，避免被返回键等旁路绕过
      if (root && root.dataset.lock === '1') return;
      if (root._close) root._close();
    },
    /** 一次关掉所有层：路由换页时用，别把上一页的面板留到新页面上 */
    closeAllSheets: function () {
      var root = document.getElementById('sheet-root');
      var stack = root && root._stack;
      if (!stack) return;
      while (stack.length) stack[stack.length - 1].close();
    },

    confirm: function (title, msg, okText, danger) {
      return new Promise(function (resolve) {
        var decided = false;
        UI.sheet({
          title: title,
          variant: 'dialog',
          body: '<div style="font-size:14px;color:var(--fg-muted);line-height:1.6">' + U.esc(msg || '') + '</div>',
          foot: UI.sheetFoot({ ok: U.esc(okText || window.I18n.t('确定')), danger: danger }),
          onMount: function (body, close) {
            var root = document.getElementById('sheet-root');
            root.querySelector('[data-yes]').onclick = function () { decided = true; close(); resolve(true); };
            root.querySelector('[data-no]').onclick = function () { decided = true; close(); resolve(false); };
          },
          // 只有用户未做选择就关闭（点遮罩 / Esc）才回 false，
          // 避免 close() 触发的 onClose 抢先 resolve(false) 而吞掉「确定」
          onClose: function () { if (!decided) { decided = true; resolve(false); } }
        });
      });
    },

    /** 选项列表弹层 */
    menu: function (title, items, opts) {
      return new Promise(function (resolve) {
        var decided = false;
        /* 选项额外支持两种字段（都可选，不影响老调用）：
         *   desc   —— 第二行小字说明，用来说明这一项到底做什么（如关注菜单的
         *             「只接收你参与或 @ 提及你的通知」）；给了 desc 时行高变大、
         *             图标顶对齐；
         *   active —— 右侧打勾，表示「当前就是这个状态」；
        *   danger —— 红色文字（删除文件这类不可逆动作，和普通项分开）。 */
        var body = items.map(function (it, i) {
          if (it === '-') return '<div class="sep-line"></div>';
          var main = it.desc
            ? '<span class="opt-txt"><span class="opt-label">' + U.esc(it.label) + '</span>' +
              '<span class="opt-desc">' + U.esc(it.desc) + '</span></span>'
            : '<span>' + U.esc(it.label) + '</span>';
          return '<button class="opt' + (it.desc ? ' opt-2line' : '') + (it.active ? ' on' : '') +
            (it.danger ? ' danger' : '') +
            '" data-i="' + i + '"' +
            (it.disabled ? ' disabled style="opacity:.45"' : '') + '>' +
            (it.icon ? '<span class="opt-ico">' + window.icon(it.icon, 18) + '</span>' : '') +
            main +
            (it.value ? '<span class="muted tiny" style="margin-left:auto">' + U.esc(it.value) + '</span>' : '') +
            (it.active ? '<span class="opt-check">' + window.icon('check', 18) + '</span>' : '') +
            '</button>';
        }).join('');
        var root = document.getElementById('sheet-root');
        UI.sheet({
          title: title, variant: 'menu', body: '<div class="menu-list">' + body + '</div>',
          onMount: function (b, close) {
            UI.$$('.opt', root).forEach(function (btn) {
              btn.onclick = function () {
                var i = +btn.getAttribute('data-i');
                if (items[i].disabled) return;   // 置灰项点了没反应，等同不存在
                decided = true;
                close();
                resolve(items[i].key !== undefined ? items[i].key : i);
              };
            });
          },
          onClose: function () { if (!decided) { decided = true; resolve(null); } }
        });
      });
    },

    /** 单选设置。第 5 个参数 onLong（可选）：某条被长按时的回调。
     *  长按不关弹层 —— 「点是选它，长按是去别处办事」的场景里，
     *  用户从浏览器回来还得能接着点。
     *
     *  没有筛选框：这版面只放几行固定选项（启动页、语言、主题这类），
     *  加了输入框反而多一步。真要筛长列表，页面那边用 UI.listPanel 的 search。
     */
    choose: function (title, items, current, onChange, onLong) {
      var body = items.map(function (it) {
        /* '-' 是分隔线，和 UI.menu 一致：单选面板里也常要把「办事的入口」
           （比如「翻译引擎管理」）和「选哪一项」分开，不然它看起来像第 0 个选项。 */
        if (it === '-') return '<div class="sep-line"></div>';
        /* 标签带 .opt-label：与 UI.menu 走同一个类，字号只由 CSS 定义一次
           （以前这里是个裸 span，靠继承 .opt 的 font-size，两套面板各算一遍） */
        return '<button class="opt' + (it.key === current ? ' on' : '') + '" data-k="' + U.esc(it.key) + '">' +
          '<span class="opt-ico">' + window.icon(it.icon || 'dot', 18) + '</span><span class="opt-label">' + U.esc(it.label) + '</span>' +
          (it.key === current ? '<span class="opt-check">' + window.icon('check', 18) + '</span>' : '') + '</button>';
      }).join('');
      var root = document.getElementById('sheet-root');
      UI.sheet({
        title: title,
        variant: 'menu',
        body: '<div class="menu-list">' + body + '</div>',
        onMount: function (bodyEl) {
          UI.$$('.opt', root).forEach(function (btn) {
            var wasLong = null;
            if (onLong) {
              wasLong = UI.bindLongPress(btn, function () {
                onLong(btn.getAttribute('data-k'));
              });
            }
            btn.onclick = function () {
              if (wasLong && wasLong()) return;   // 长按松手带出来的 click：吞掉
              var k = btn.getAttribute('data-k');
              UI.closeSheet();
              if (onChange) onChange(k);
            };
          });
        }
      });
    },

    prompt: function (title, opt) {
      opt = opt || {};
      return new Promise(function (resolve) {
        var decided = false;
        var body =
          (opt.desc ? '<p class="muted tiny" style="margin:0 0 10px">' + U.esc(opt.desc) + '</p>' : '') +
          UI.field({
            control: UI.input({
              id: 'pv', type: opt.type || 'text', value: opt.value || '', placeholder: opt.placeholder || ''
            })
          });
        UI.sheet({
          title: title, body: body,
          foot: UI.sheetFoot({ ok: U.esc(opt.ok || window.I18n.t('确定')) }),
          onMount: function (b, close) {
            var root = document.getElementById('sheet-root');
            var input = root.querySelector('#pv');
            setTimeout(function () { input.focus(); }, 120);
            root.querySelector('[data-yes]').onclick = function () { var v = input.value; decided = true; close(); resolve(v); };
            root.querySelector('[data-no]').onclick = function () { decided = true; close(); resolve(null); };
          },
          onClose: function () { if (!decided) { decided = true; resolve(null); } }
        });
      });
    },

    /* ---------- 片段 ---------- */
    /**
     * 头像。
     *
     * @param {string} login  用户名；空（ghost / 已注销）时不生成链接
     * @param {string} url    头像地址
     * @param {number} size   边长
     * @param {boolean} square 组织用方角
     * @param {boolean} link  是否包成「点一下进他主页」。
     *                        默认 false —— 个人主页自己的头像不该跳到自己，
     *                        列表款（list-row）整行本来就带 data-go，
     *                        再套一层反而变成链接套链接。
     *                        只有会话流里那些「孤零零的头像」需要它。
     */
    avatar: function (login, url, size, square, link) {
      var s = size || 32;
      var cls = 'avatar av-' + s + (square ? ' sq' : '');
      var src = U.avSrc ? U.avSrc(url, s * 2) : (url || '');
      var img = '<img class="' + cls + '" width="' + s + '" height="' + s + '" loading="lazy" src="' + U.esc(src) + '" alt="' + U.esc(login || '') + '" onerror="this.style.visibility=\'hidden\'">';
      if (!link || !login) return img;
      return '<span class="av-link" data-go="/' + U.esc(login) + '" role="button" tabindex="0">' + img + '</span>';
    },

    /* ---- 限流倒计时 ----
     * 报错框里放一个 [data-rate] 的 span，这里统一按秒刷新它的文字，
     * 到点后把同一段里的重试按钮解锁。放在全局而不是各页面自己起定时器：
     * 错误框的注入点太多（十几个 catch），一处漏了就永远是「已达上限」。
     */
    rateSpan: function (e) {
      if (!e || !e.rateLimited) return '';
      var at = e.resetAt || 0;
      if (!at || at <= Date.now()) return window.I18n.t('接口频率已达上限，稍等片刻再试。');
      return '<span data-rate="' + at + '">' + window.I18n.t('接口频率已达上限，') + Math.ceil((at - Date.now()) / 1000) + window.I18n.t(' 秒后可重试。') + '</span>';
    },
    startRateTicker: function () {
      if (UI._rateTimer) return;
      UI._rateTimer = setInterval(function () {
        var els = document.querySelectorAll('[data-rate]');
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          var at = +el.getAttribute('data-rate') || 0;
          var left = Math.ceil((at - Date.now()) / 1000);
          if (left > 0) {
            el.textContent = window.I18n.t('接口频率已达上限，') + left + window.I18n.t(' 秒后可重试。');
          } else {
            el.textContent = window.I18n.t('现在可以重试了。');
            el.removeAttribute('data-rate');
            var box = el.parentNode;
            var btns = box ? box.querySelectorAll('button') : [];
            for (var j = 0; j < btns.length; j++) btns[j].removeAttribute('disabled');
          }
        }
      }, 1000);
    },
    skeleton: function (n) {
      var s = '';
      for (var i = 0; i < (n || 5); i++) {
        s += '<div class="skel skel-row w80"></div><div class="skel skel-row w40"></div>';
        s += '<div style="height:8px"></div>';
      }
      return '<div class="card flat" style="border:0">' + s + '</div>';
    },

    /**
     * 空态 / 错误态：图标 + 一句标题 + 可选说明 + 可选按钮组。
     *
     *   UI.empty('repo', '还没有仓库', '创建第一个仓库…')                  // 纯文字（自动转义）
     *   UI.empty({ icon:'alert', title:'加载失败', desc: hint,             // hint 里带 HTML 就 raw
     *              raw:1, actions: '<button class="btn mt12" id="retry">重试</button>' })
     *
     * 「读取日志失败」「公开动态加载失败」「仓库列表空」「UI.errorBox」四处原本
     * 各拼一遍 `<div class="empty">` + icon + .t + .d，连图标尺寸都是 32/36/40 三个值。
     */
    empty: function (iconName, title, desc, opt) {
      if (iconName && typeof iconName === 'object') {
        opt = iconName;
        iconName = opt.icon; title = opt.title; desc = opt.desc;
      }
      opt = opt || {};
      var f = opt.raw ? function (x) { return String(x); } : U.esc;
      return '<div class="empty">' + window.icon(iconName || 'inbox', 40) +
        '<div class="t">' + f(title || window.I18n.t('空空如也')) + '</div>' +
        (desc ? '<div class="d">' + f(desc) + '</div>' : '') +
        (opt.actions || '') + '</div>';
    },

    stateBadge: function (it, isPR) {
      if (isPR) {
        if (it.merged) return '<span class="state merged">' + window.icon('git-merge', 14) + window.I18n.t(' 已合并</span>');
        if (it.draft) return '<span class="state draft">' + window.icon('git-pull-request-draft', 14) + window.I18n.t(' 草稿</span>');
        if (it.state === 'closed') return '<span class="state closed">' + window.icon('git-pull-request', 14) + window.I18n.t(' 已关闭</span>');
        return '<span class="state open">' + window.icon('git-pull-request', 14) + window.I18n.t(' 待合并</span>');
      }
      if (it.state === 'closed' || it.state_reason) {
        return '<span class="state ' + (it.state_reason === 'completed' ? 'merged' : 'closed') + '">' +
          window.icon(it.state_reason === 'completed' ? 'issue-closed' : 'skip', 14) +
          (it.state_reason === 'not_planned' ? window.I18n.t(" 未计划") : window.I18n.t(" 已关闭")) + '</span>';
      }
      return '<span class="state open">' + window.icon('issue-opened', 14) + window.I18n.t(' 待处理</span>');
    },

    langBar: function (langs) {
      if (!langs || !Object.keys(langs).length) return '';
      var total = 0, k;
      for (k in langs) total += langs[k];
      if (!total) return '';
      var keys = Object.keys(langs).sort(function (a, b) { return langs[b] - langs[a]; });
      var bar = keys.map(function (name) {
        var pct = (langs[name] / total * 100).toFixed(2);
        return '<span style="width:' + pct + '%;background:' + U.langColor(name) + ';display:block;height:100%"></span>';
      }).join('');
      var legend = keys.slice(0, 6).map(function (name) {
        return '<span><i style="background:' + U.langColor(name) + '"></i>' + U.esc(name) + ' ' + (langs[name] / total * 100).toFixed(1) + '%</span>';
      }).join('');
      return '<div class="lang-bar">' + bar + '</div><div class="lang-legend">' + legend + '</div>';
    },

    /** 数字统计行 */
    stats: function (items) {
      return '<div class="row-meta">' + items.filter(Boolean).map(function (it) {
        return '<span>' + (it.icon ? window.icon(it.icon, 13) : '') + U.esc(it.text) + '</span>';
      }).join('') + '</div>';
    },

    /** 分段控件 */
    seg: function (id, items, current) {
      return '<div class="seg" id="' + id + '">' + items.map(function (it) {
        return '<button data-v="' + U.esc(it.key) + '" class="' + (it.key === current ? 'active' : '') + '">' + U.esc(it.label) + '</button>';
      }).join('') + '</div>';
    },

    /**
     * 两档「换一批数据」的切换条，两格平分整行（仓库 / Gist）。
     *
     * 和 UI.seg 的分工：
     *   · seg 是**同一批数据换一种排法 / 筛法**（最近更新 / Star 数、未读 / 已读）；
     *   · 这个换的是**另一份数据源**，所以按钮同宽、能一眼看出是两档；
     *     `.tabs` 默认 `flex:none`（跟着文字宽度挤在一起），这里配 `.tabs.pair`
     *     让两格各占一半，并由它把这枚控件改成主题圆角的分段样式。
     *
     * 「我的 Star」「首页 → 选择」和「首页 → 快捷列表」三处共用它：两处在页面里、
     * 一处在弹层里，样式和文案都由这里出，才不至于各写一份、早晚长得不一样。
     * 左右留白不写在组件里 —— 调用点外面套一个 `.tabs-pad`（贴在标题下的再加 `sec`），
     * 这样页面里能和筛选框对齐、弹层里跟着弹层自己的内边距走。
     */
    pairTabs: function (id, items, current) {
      return '<div class="tabs pair" id="' + id + '">' + items.map(function (it) {
        return '<button data-v="' + U.esc(it.key) + '" class="' + (it.key === current ? 'active' : '') + '">' +
          U.esc(it.label) + '</button>';
      }).join('') + '</div>';
    },

    /* ---------- 输入框 / 搜索框：全 App 唯一出口 ---------- */
    /**
     * 单行输入框。
     *
     * 这个 App 里「一行文字」的输入以前是各页面手写 markup：`<input class="input"
     * id="…" value="' + U.esc(…) + '" …>`，属性顺序、要不要 autocomplete、
     * 有没有 spellcheck 全靠写的人记得 —— 同一件事在 60 多个地方抄。
     * 现在统一从这里出，调用方只描述「要什么」，属性拼装和转义都在一处。
     *
     *   UI.input({ id:'ef-msg', value: msg, placeholder: 'Describe', attrs:'readonly' })
     *   UI.input({ id:'er-tag', mono:1, value: rel.tag_name, autocomplete:'off' })
     *
     * 说明：
     *   · value / placeholder 一律走 U.esc —— 调用方不要再自己 esc 一遍
     *   · 没传 autocomplete 就**不输出**该属性（保持各表单原有行为）
     *   · 少见的属性（readonly / disabled / spellcheck / style…）走 attrs 原样拼
     *   · 宽度只有两档：默认（占满一行，放 URL / Key / 名称）和 size:'num'
     *     （74px 右对齐，放「慢阈值 200」这种一个数就够的）。档位由 .input.num
     *     定，不再由外层容器决定 —— 以前数字框的宽度写在 `.ds-num .input` 里，
     *     等于「谁套了这层壳谁才窄」，换个地方就得再写一条 CSS。
     */
    input: function (o) {
      o = o || {};
      var a = ['class="input' + (o.mono ? ' mono' : '') + (o.size === 'num' ? ' num' : '') + '"'];
      if (o.id !== undefined && o.id !== null && o.id !== '') a.push('id="' + U.esc(String(o.id)) + '"');
      if (o.type) a.push('type="' + U.esc(String(o.type)) + '"');
      if (o.value !== undefined && o.value !== null) a.push('value="' + U.esc(String(o.value)) + '"');
      if (o.placeholder !== undefined && o.placeholder !== null) a.push('placeholder="' + U.esc(String(o.placeholder)) + '"');
      if (o.maxlength) a.push('maxlength="' + o.maxlength + '"');
      if (o.inputmode) a.push('inputmode="' + U.esc(String(o.inputmode)) + '"');
      if (o.autocapitalize) a.push('autocapitalize="' + U.esc(String(o.autocapitalize)) + '"');
      if (o.autocorrect) a.push('autocorrect="' + U.esc(String(o.autocorrect)) + '"');
      if (o.autocomplete) a.push('autocomplete="' + U.esc(String(o.autocomplete)) + '"');
      if (o.readonly) a.push('readonly');
      if (o.disabled) a.push('disabled');
      if (o.attrs) a.push(o.attrs);
      return '<input ' + a.join(' ') + '>';
    },

    /**
     * 搜索 / 筛选框：一个圆角输入槽 + 右侧清除按钮，一整块。
     *
     * 五个页面（搜索、仓库列表、Star 列表、分支选择、面板内置）以前各写一遍
     * 同样的 markup，连图标的字号都要各调一次。现在只有这一份：
     *
     *   UI.searchBox({ id:'rf', placeholder:'筛选仓库…', value: q })
     *   …插进页面后：UI.onSearch(host, 'rf', { input: fn, clear: fn })
     *
     * 左侧不再放放大镜：那图标占的是输入空间，而搜索框本来就长在搜索页/筛选栏里，
     * 用途一目了然；腾出来的位置给文字。清除按钮**浮在输入框内部右侧**（绝对定位），
     * 有内容才出现，不再另占一格宽度。
     *
     * 清除按钮的 id 默认是 `<id>c`，要沿用老 id 就传 clearId。
     * 里面那个 input 仍然是 `.input`（UI.input 生成的），但 `.search-input input`
     * 把它的框、圆角和聚焦光晕都撤掉了：整块灰槽才是「搜索框」，聚焦的蓝边也画在
     * 槽上（`.search-input:focus-within`），圆角才跟槽一致。
     */
    searchBox: function (o) {
      o = o || {};
      var id = o.id || 'q';
      var cid = o.clearId || (id + 'c');
      var hasClear = o.clear !== false;
      return '<div class="search-input' + (hasClear ? ' has-clear' : '') + '">' +
        UI.input({ id: id, value: o.value, placeholder: o.placeholder, type: o.type,
          autocomplete: 'off', attrs: o.inputAttrs }) +
        (hasClear
          ? '<button class="clear" id="' + cid + '"' + (o.value ? '' : ' hidden') + '>' +
            window.icon('x-circle-fill', 16) + '</button>'
          : '') + '</div>';
    },

    /**
     * 给 UI.searchBox 出来的那块接线：输入 → input 回调，回车 → enter，
     * 点清除 → 清空后回调 clear（没给 clear 就当成「清空再按输入处理」）。
     * 同时负责清除按钮的显隐 —— 这条以前每个调用点都自己写。
     *
     * 返回 { el, value(), sync() }。
     */
    onSearch: function (scope, id, cfg) {
      cfg = cfg || {};
      var el = UI.$('#' + id, scope);
      if (!el) return null;
      var cid = cfg.clearId || (id + 'c');
      var clr = UI.$('#' + cid, scope);
      var api = {
        el: el,
        value: function () { return String(el.value || '').trim(); },
        sync: function () { if (clr) clr.hidden = !String(el.value || '').length; }
      };
      el.addEventListener('input', function () {
        api.sync();
        if (cfg.input) cfg.input(api.value());
      });
      if (cfg.enter) el.addEventListener('keydown', function (e) { if (e.key === 'Enter') cfg.enter(api.value()); });
      if (clr) clr.onclick = function () {
        el.value = '';
        api.sync();
        if (cfg.clear) cfg.clear(el);
        else if (cfg.input) cfg.input('');
        try { el.focus(); } catch (e) { }
      };
      api.sync();
      return api;
    },

    /**
     * 数字框 + 单位：`[ 200 ] KB/s`，文字在左、框在右那种行里的右半边。
     *
     * 慢阈值 / 进度保护比例 / 活动时间范围 三处原来各写一遍同样的
     * `<span class="ds-num"><input …><span class="ds-unit">…</span></span>`，
     * 连 min/max 拼字符串的顺序都一样。现在只从这里出。
     *
     *   UI.numBox({ id:'ds-slow', value: 200, unit: 'KB/s', attrs: 'min="32" max="10240"' })
     */
    numBox: function (o) {
      o = o || {};
      return '<span class="ds-num">' +
        UI.input({ id: o.id, size: 'num', type: o.type || 'number',
          inputmode: o.inputmode || (o.type === 'number' || !o.type ? 'numeric' : ''),
          value: o.value, attrs: o.attrs }) +
        (o.unit ? '<span class="ds-unit">' + o.unit + '</span>' : '') + '</span>';
    },

    /**
     * 设置行：左边标题 + 一行说明，右边一个控件（数字框 / 开关 / 箭头）。
     *
     * 「下载设置」两行、「活动筛选」的时间范围一行，结构一字不差地抄了三遍。
     *
     *   UI.settingRow({ title: t('慢阈值'), desc: t('连续 3 秒都低于它就换道'),
     *                   control: UI.numBox({ id:'ds-slow', … }) })
     */
    settingRow: function (o) {
      o = o || {};
      return '<div class="list-row ch-row"' + (o.attrs ? ' ' + o.attrs : '') + '>' +
        '<span class="row-main"><span class="row-title">' + U.i18nText(o.title) + '</span>' +
        (o.desc ? '<span class="row-desc">' + U.i18nText(o.desc) + '</span>' : '') + '</span>' +
        (o.control || '') + '</div>';
    },

    /**
     * 表单格：`<label>` + 控件 + 可选说明。全应用 80 多处 `<div class="field">` 的壳。
     *
     *   UI.field({ label: t('测速样本地址'), control: UI.input({…}), hint: t('留空就用内置默认样本。') })
     *   UI.field({ label: t('通道地址'), req: 1, control: …, hint: … })   // 必填带红星
     *
     * 说明里要换行 / 加粗就自己拼 HTML 传 hint（它原样放进去，不再转义）。
     */
    field: function (o) {
      o = o || {};
      var h = '<div class="field"' + (o.attrs ? ' ' + o.attrs : '') + '>';
      if (o.label != null) {
        h += '<label>' + U.i18nText(o.label) + (o.req ? ' <span style="color:var(--danger)">*</span>' : '') + '</label>';
      }
      h += (o.control || '');
      if (o.hint) h += '<div class="hint">' + o.hint + '</div>';
      return h + '</div>';
    },

    /**
     * 弹层底栏按钮组：取消 + （可选）额外的、主按钮。
     *
     * 三十多处弹层的 foot 都是同一句 `'<button class="btn" data-no>取消</button>
     * <button class="btn primary" data-yes>保存</button>'`，只有文案不同 ——
     * 谁少写一个 data-yes、谁把 primary 写成默认，全凭手感。
     *
     *   UI.sheetFoot({ ok: t('保存') })
     *   UI.sheetFoot({ ok: t('删除'), danger: 1 })                       // 危险操作
     *   UI.sheetFoot({ cancel: t('关闭'), ok: t('搜索') })
     *   UI.sheetFoot({ cancel: false, ok: t('完成') })                    // 只有一个按钮
     *   UI.sheetFoot({ ok: t('确认删除'), okDisabled: 1, danger: 1 })      // 先勾再解锁
     *
     * 交接约定不变：取消仍然带 data-no、主按钮带 data-yes，页面自己接 onClick。
     */
    sheetFoot: function (o) {
      o = o || {};
      /* 文案直接写中文也认（U.i18nText）：查得到词条就换成当前语言，
         查不到或本来就带着标签就原样出去 —— 「取消 / 保存」这类到处都是的字
         不会再出现半边英文半边中文 */
      var say = U.i18nText;
      var h = '';
      if (o.cancel !== false) h += '<button class="btn" data-no>' + say(o.cancel || window.I18n.t('取消')) + '</button>';
      if (o.extra) h += o.extra;
      if (o.ok != null) {
        h += '<button class="btn ' + (o.danger ? 'danger' : 'primary') + '" data-yes' +
          (o.okDisabled ? ' disabled' : '') + '>' + say(o.ok) + '</button>';
      }
      return h;
    },

    /* ---------- 统一的「列表面板」 ---------- */
    /**
     * 「我名下」那些页长得是同一件事：上面一排筛选（分段 / 搜索），下面一列条目，
     * 外加骨架屏、空态、流式尾行。以前「我的议题」「我的 PR」「我的 Gist」各写了一套，
     * 连「筛不到时那句提示」都是三份差不多的代码；改个内边距要找三处。
     *
     * 现在收成一个框架，调用方只管三件：把行画进 p.body、行上带 data-q、关键词变了调 p.filter()。
     *
     *   var p = UI.listPanel(host, {
     *     id: 'mg',                                        // 元素 id 前缀
     *     seg: { items: [...], value: 'mine' },            // 可选：分段控件
     *     search: '按描述或文件名筛选',                     // 可选：搜索框 placeholder
     *     tip: '没有匹配的 Gist',                          // 可选：零命中时的提示
     *     skeleton: 4,                                     // 可选：骨架行数
     *     pin: true                                        // 可选：筛选区钉在顶上，列表自己滚
     *   });
     *   p.onSeg = function (key) { … };                    // 分段点击
     *   p.body.innerHTML = …;                              // 列表画进来
     *   p.filter();                                        // 关键词变了就调一次
     *
     * 约定：能被筛的行必须带 `data-q="要比对的文字"`（小写）。行是 DOM，筛就是
     * 切换 display —— 这样「先到先上屏」的流式列表和「一次画完」的列表共用一套。
     */
    listPanel: function (host, cfg) {
      cfg = cfg || {};
      var id = cfg.id || 'lp';
      var hasSeg = !!(cfg.seg && cfg.seg.items && cfg.seg.items.length);
      var hasSearch = !!cfg.search;
      var head = '';
      if (hasSeg) {
        head += '<div class="seg-wrap" style="padding:10px 12px">' +
          UI.seg(id + 'seg', cfg.seg.items, cfg.seg.value) + '</div>';
      }
      if (hasSearch) {
        head += '<div style="padding:' + (hasSeg ? '0' : '10px') + ' 12px 10px">' +
          UI.searchBox({ id: id + 'q', placeholder: cfg.search }) + '</div>';
      }
      var list = '<div id="' + id + 'list">' + UI.skeleton(cfg.skeleton || 4) + '</div>';
      /* pin：分段 / 筛选框钉在顶部，滚动只发生在下面那段（见 .lp-page）。
         以前整页一起滚（滚动条长在 #view 上），列表一长，顶上的筛选框就滚没了，
         用户只能滑回最上面看自己筛的是什么。 */
      host.innerHTML = cfg.pin
        ? '<div class="lp-page"><div class="lp-head">' + head + '</div><div class="lp-scroll">' + list + '</div></div>'
        : head + list;

      var api = {
        body: UI.$('#' + id + 'list', host),
        segEl: hasSeg ? UI.$('#' + id + 'seg', host) : null,
        state: null,
        queryEl: hasSearch ? UI.$('#' + id + 'q', host) : null,
        search: null,
        onSeg: null,
        /** 当前关键词（小写、去空白） */
        keyword: function () { return api.queryEl ? String(api.queryEl.value || '').trim().toLowerCase() : ''; },
        /** 按当前关键词筛一遍（行是 DOM，切 display 即可） */
        filter: function () {
          if (!hasSearch) return;
          UI.filterRows(api.body, api.keyword(), cfg.tip || window.I18n.t("没有匹配的条目"));
          if (api.search) api.search.sync();
        }
      };

      api.state = UI.listState(api.body);
      if (hasSeg) {
        UI.$$('#' + id + 'seg button', host).forEach(function (b) {
          b.onclick = function () {
            UI.$$('#' + id + 'seg button', host).forEach(function (x) { x.classList.remove('active'); });
            b.classList.add('active');
            if (api.onSeg) api.onSeg(b.getAttribute('data-v'));
          };
        });
      }
      if (hasSearch) {
        api.search = UI.onSearch(host, id + 'q', { input: function () { api.filter(); } });
      }
      return api;
    },

    /**
     * 按关键词筛「已经画出来的行」：`display` 而不是 `hidden` ——
     * `.list-row` 自己带 `display:flex`，会把 `[hidden]` 的 `display:none` 盖掉。
     * 要比对的文字优先取 `data-q`（渲染时就知道的干净文本），没有就退回这一行的
     * `textContent` —— 这样任何列表都能被筛，不必每条渲染器都补 data-q。
     * 零命中时在末尾补一句提示（复用同一个节点，不留空壳）。
     */
    filterRows: function (box, kw, tipText, sel) {
      if (!box) return 0;
      var rows = UI.$$(sel || '.list .list-row', box);
      var hit = 0;
      rows.forEach(function (el) {
        var q = el.getAttribute('data-q');
        if (q === null) q = (el.textContent || '').toLowerCase();
        var on = !kw || q.indexOf(kw) >= 0;
        el.style.display = on ? '' : 'none';
        if (on) hit++;
      });
      var tip = box.querySelector('.lp-empty');
      if (kw && rows.length && !hit) {
        if (!tip) {
          tip = document.createElement('div');
          tip.className = 'row-desc lp-empty';
          tip.style.cssText = 'padding:18px 14px;text-align:center';
          box.appendChild(tip);
        }
        tip.textContent = tipText;
      } else if (tip) {
        tip.remove();
      }
      return hit;
    },

    /**
     * 列表的四种「状态」：骨架、空态、错误、上屏 —— 以前每个列表渲染器各写一遍
     * （`innerHTML = skeleton` / `UI.empty(...)` / `catch → errorBox`），
     * 空态的图标和文案口径也就各写各的。这里收在一处，渲染器只管出行 HTML。
     *
     *   var st = UI.listState(box);
     *   st.loading(4); st.empty('people', '暂无用户'); st.error(e); st.list(rows);
     */
    listState: function (box) {
      return {
        loading: function (n) { box.innerHTML = UI.skeleton(n || 4); },
        empty: function (icon, title, desc) { box.innerHTML = UI.empty(icon, title, desc || ''); },
        error: function (e) { box.innerHTML = UI.errorBox(e); },
        /** 出一列行；零行时返回 false，交给调用方决定空态文案 */
        list: function (rows) {
          if (!rows || !rows.length) { box.innerHTML = ''; return false; }
          box.innerHTML = '<div class="list">' + rows.join('') + '</div>';
          if (window.bindRepoCards) window.bindRepoCards(box);
          return true;
        }
      };
    },

    /* ---------- 图片查看 ---------- */
    viewImage: function (src) {
      var root = document.getElementById('viewer-root');
      /* 大图 + 右上角「保存」按钮。
       * 点空白处关闭，点按钮保存图片到相册，互不干扰。 */
      root.innerHTML =
        '<img src="' + U.esc(src) + '" alt="">' +
        '<button class="viewer-save" aria-label="' + window.I18n.t("保存到相册") + '" title="' + window.I18n.t("保存到相册") + '">' +
          window.icon('download', 22) +
        '</button>';
      root.classList.add('show');
      root.onclick = function (e) {
        /* 点保存按钮不关闭查看器 */
        if (e.target && e.target.closest && e.target.closest('.viewer-save')) return;
        UI.closeViewer();
      };
      var btn = root.querySelector('.viewer-save');
      if (btn) btn.onclick = function () {
        /*
          直接交给原生 saveImage。

          以前这里调 MD.saveImageToAlbum —— 那是「长按直存」那轮加的包装，
          后来回退版本时 md.js 退了、这两个文件没退干净，函数没了却还在调。
          靠 `typeof === 'function'` 兜着才没炸，但状态已经不一致了，
          索性清掉，回到和长按同一条最短路。

          大图查看器拿到的 src 常常已是 data: URI（README 快车道换的），
          原生认得它，直接解出来存，不会拿它去发 HTTP。
        */
        if (window.Native && typeof window.Native.saveImage === 'function') {
          window.Native.saveImage(src);
        } else if (window.NativeBridge && typeof window.NativeBridge.saveImage === 'function') {
          window.NativeBridge.saveImage(src);
        }
      };
    },

    /** 关闭图片查看器；返回是否真的有关闭动作（供返回键判断） */
    closeViewer: function () {
      var root = document.getElementById('viewer-root');
      if (!root || !root.classList.contains('show')) return false;
      root.classList.remove('show');
      root.innerHTML = '';
      return true;
    },

    /**
     * 一块内容被原地重画之后，知会一下翻译。
     *
     * 列表/搜索结果这类内容是直接在原容器上 innerHTML 重画的，不走 Router ——
     * 没有 pushState、也没有 hashchange，翻译那边判断「页面换了」的两个信号
     * 一个都不会响，只能靠 MutationObserver 的兜底链去发现改动，
     * 那一拍的等待是直接叠在网络往返后面的。
     *
     * 详见 translate.js 里 refresh() 的说明。这里放 UI 是为了让每个页面都能
     * 用同一句话，不用各自复制一份；翻译模块没起来时什么也不做。
     */
    noticeRefresh: function (box) {
      try {
        if (box && window.GhTranslator && window.GhTranslator.refresh) {
          window.GhTranslator.refresh(box);
        }
      } catch (e) {
     /* 不许挡住页面自己的渲染 */ }
    },
  };

  window.UI = UI;

})();
