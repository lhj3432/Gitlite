/* ============================================================
 * 网页「杂物」过滤 —— 广告位、浮窗、飘图、扫码/下载 App 提示条
 *
 * 内置浏览器打开的是别人的页面，正文以外常常压着一堆东西：底部「下载 App」条、
 * 右下角二维码浮窗、扫码关注的气泡、占半屏的插屏广告、广告联盟的 <iframe>。
 * 这一份只负责把它们收掉，不碰正文。
 *
 * 判定分四类，从「硬证据」到「经验判断」：
 *
 *   ① 广告联盟的 iframe —— src 域名/路径命中广告网络（googlesyndication、
 *      doubleclick、amazon-adsystem、taboola、criteo…）。域名是硬证据，不会误伤。
 *   ② 广告容器 —— <ins class="adsbygoogle">、id/class 里整词写着 ad-slot / ad-unit。
 *   ③ 浮起来的推广块 —— position:fixed|sticky，且：
 *        · 文字很短（≤80 字）且整段是推广语（下载 App / 打开 App / 扫码 / 二维码 / 广告…），或
 *        · class/id 里整词写着 float / popup / pop-ad / qrcode / app-guide 之类；
 *   ④ 飘图 —— 高 z-index（≥300）、占屏 5%–45%、几乎没有文字、里面是图/画布/视频。
 *
 * 明确不碰的（宁可漏，不可误删）：
 *   · html / body / main / article / nav / header / footer；
 *   · 任何里面装着 <main>/<article> 的块（那是正文容器，只是配色上「浮」着）；
 *   · 占屏超过 60% 的固定层（更可能是正文遮罩或全屏播放器，交给用户自己关）；
 *   · 站内自己的底部导航（是 <nav>，第 ③ 类直接排除）。
 *
 * 命中后只做一件事：`display:none !important`，并在元素上留 `data-gl-hide="<原因>"`
 * 便于排查。不删节点 —— 有些框架会拿节点状态做逻辑，删了会报错。
 * ============================================================ */
(function () {
  'use strict';
  if (window.__glCleanV === 1) return;
  window.__glCleanV = 1;

  var MARK = 'data-gl-hide';      // 已隐藏
  var SEEN = 'data-gl-judged';    // 判过（第二趟不再重复算，省主线程）
  var hidden = 0;

  /* 广告网络的域名/路径：命中即隐藏，不看布局 */
  var AD_HOST = /(googlesyndication|doubleclick|googleadservices|adservice\.google|amazon-adsystem|adsystem|adnxs|pubmatic|rubiconproject|criteo|taboola|outbrain|moatads|smartadserver|adform|bidswitch)/i;
  var AD_PATH = /(^|\/)(pagead|adsbygoogle|adserver|adx|ads?\/)/i;

  /* 推广语：只认「让你离开这一页 / 扫码 / 明说是广告」的措辞 */
  var PROMO = /(下载\s*(APP|App|app|客户端)|打开\s*(APP|App|app)|扫码|扫一扫|二维码|广告|用\s*App\s*打开|去\s*(APP|App|app)\s*内|打开应用|立即下载)/;

  /* class/id 里整词出现的浮动件名字（整词匹配，避免 download 之类误伤） */
  var NAME = /(^|[-_\s])(float(ing)?|pop-?up|pop-?ad|fixed-ad|float-?ad|ad-?float|qrcode|qr-code|app-guide|download-guide)([-_\s]|$)/i;

  function keep(el) {
    return /^(HTML|BODY|MAIN|ARTICLE|NAV|HEADER|FOOTER)$/.test(el.tagName);
  }

  /* 里面装着正文容器的一律不碰 */
  function wrapsMain(el) {
    try {
      return !!(el.querySelector && el.querySelector('main,article,[role="main"],.article,.post,.post-content,.content'));
    } catch (e) { return false; }
  }

  function hide(el, why) {
    if (!el || el.hasAttribute(MARK)) return;
    el.setAttribute(MARK, why);
    try { el.style.setProperty('display', 'none', 'important'); } catch (e) { }
    hidden++;
  }

  /**
   * 判一个元素。
   * @param {boolean} force  class 变了要重判（不受 SEEN 限制）
   */
  function judge(el, force) {
    if (!el || el.nodeType !== 1 || keep(el)) return;
    if (!force && el.hasAttribute(SEEN)) return;
    if (el.hasAttribute(MARK)) return;

    var tag = el.tagName;

    /* ① 广告联盟 iframe */
    if (tag === 'IFRAME') {
      var src = el.getAttribute('src') || el.getAttribute('data-src') || '';
      if (src && (AD_HOST.test(src) || AD_PATH.test(src))) hide(el, 'ad-frame');
      el.setAttribute(SEEN, '');
      return;
    }

    var idc = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');

    /* ② 硬标记的广告位 */
    if (tag === 'INS' || /(^|[-_\s])(adsbygoogle|ad-slot|adslot|ad-unit)([-_\s]|$)/i.test(idc)) {
      hide(el, 'ad-slot');
      el.setAttribute(SEEN, '');
      return;
    }

    var cs;
    try { cs = getComputedStyle(el); } catch (e) { return; }
    if (cs.display === 'none' || cs.visibility === 'hidden') {
      el.setAttribute(SEEN, '');
      return;
    }

    /* ③④ 只判「浮起来的」：普通文档流里的块是正文的一部分，不动 */
    if (cs.position !== 'fixed' && cs.position !== 'sticky') {
      el.setAttribute(SEEN, '');
      return;
    }
    if (wrapsMain(el)) { el.setAttribute(SEEN, ''); return; }

    var r = el.getBoundingClientRect();
    var vw = window.innerWidth || 400, vh = window.innerHeight || 800;
    var area = Math.max(0, r.width) * Math.max(0, r.height);
    if (area <= 0 || area > vw * vh * 0.6) { el.setAttribute(SEEN, ''); return; }

    var txt = '';
    try { txt = (el.innerText || '').trim(); } catch (e) { }

    if (txt.length <= 80 && PROMO.test(txt)) { hide(el, 'promo-float'); el.setAttribute(SEEN, ''); return; }
    if (NAME.test(idc)) { hide(el, 'named-float'); el.setAttribute(SEEN, ''); return; }

    var z = parseInt(cs.zIndex, 10) || 0;
    if (z >= 300 && area >= vw * vh * 0.05 && txt.length < 40 &&
        el.querySelector && el.querySelector('img,picture,canvas,svg,video')) {
      hide(el, 'float-image');
    }
    el.setAttribute(SEEN, '');
  }

  /** 整页过一遍（只判没判过的，第二趟只花在新出现的元素上） */
  function scanAll() {
    var els = document.querySelectorAll('body *');
    for (var i = 0; i < els.length; i++) judge(els[i]);
  }

  var mo = null;

  /**
   * 装上过滤器。原生在 onPageStarted 就调（那时 body 还不存在）与 onPageFinished
   * 各调一次，所以这里要能「等 body 出现再装」，并且重复调用只装一次。
   */
  window.__glClean = function () {
    if (window.__glCleanOn) return;
    var tries = 200;
    (function boot() {
      if (window.__glCleanOn) return;
      if (!document || !document.body) {
        if (--tries > 0) setTimeout(boot, 10);
        return;
      }
      install();
    })();
  };

  function install() {
    try {
      window.__glCleanOn = 1;
      scanAll();
      if (window.MutationObserver) {
        if (mo) mo.disconnect();
        mo = new MutationObserver(function (muts) {
          for (var i = 0; i < muts.length; i++) {
            var m = muts[i];
            if (m.type === 'attributes') { judge(m.target, true); continue; }
            var add = m.addedNodes;
            for (var j = 0; j < add.length; j++) {
              var nd = add[j];
              if (!nd || nd.nodeType !== 1) continue;
              judge(nd);
              if (nd.querySelectorAll) {
                var list = nd.querySelectorAll('*');
                for (var k = 0; k < list.length && k < 300; k++) judge(list[k]);
              }
            }
          }
        });
        mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
      }
      /* 懒加载的浮层常常「先插进来、过一会儿才定位」：再补一遍 */
      setTimeout(function () { try { scanAll(); } catch (e) { } }, 2500);
    } catch (e) { }
  }

  /** 隐藏了多少个（排查用） */
  window.__glCleanCount = function () { return hidden; };
})();
