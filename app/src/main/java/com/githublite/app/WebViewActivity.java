package com.githublite.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.window.OnBackInvokedDispatcher;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

/**
 * 应用内浏览器。
 * 用于在 App 内部打开 GitHub 页面（如「创建访问令牌」），
 * 与主界面共享 Cookie，用户登录态可复用。
 */
public class WebViewActivity extends Activity {

    public static final String EXTRA_URL = "url";
    public static final String EXTRA_TITLE = "title";

    private WebView webView;
    /** 当前地址：渲染进程崩溃后重建要用它把页面拉回来 */
    private String currentUrl;
    private ProgressBar bar;
    private TextView titleView;
    private android.widget.EditText addr;
    private FrameLayout wrap;
    // 视频全屏（同 MainActivity：不接回调，点全屏按钮就没反应）
    private View customView;
    private WebChromeClient.CustomViewCallback customCb;

    /* ---------------- 换道 ----------------
     * 内置浏览器里没有令牌（页面是匿名的），所以请求跟主界面下载一样，可以
     * 交给「下载通道」那条链：直连永远第一，直连不通才按通道表轮流换。
     * originUrl 存的是**没加前缀**的原始地址：换道重载后 currentUrl 会变成
     * 「前缀 + 地址」，再拿它生成候选就套娃了。 */
    private String originUrl;

    /* ---------------- 当前页 ----------------
     * 正在打开的那一页（主界面要叫它回前台时就找这个）。同时只可能有一个。 */
    private static volatile WebViewActivity CURRENT;

    /* ---------------- 最小化到应用 ----------------
     * 语义：把这一页「挂起」，不是关掉。
     *   · 点顶栏的最小化 → 拉起 MainActivity，本页留在后台（独立任务，不会被清栈）；
     *   · 主界面顶栏那枚「回到浏览器」→ 把本页所在任务叫回前台（onNewIntent 空转，
     *     除非带了新地址，否则**一次都不重载**，滚动位置、表单、视频时间线全在）；
     *   · 只有点 ✕ 或返回到底才是真的关（走 closeToApp，关闭后仍回到应用里）。
     * suspended 只用来告诉主界面「浏览器还挂着一个」，以及挂起期间别算底栏点击。 */
    private static volatile boolean suspended;

    /** 是否有一页正挂在后台（主界面据此显示「回到浏览器」按钮） */
    public static boolean isSuspended() {
        return suspended && CURRENT != null;
    }
    /** 配色适配脚本正文（同上） */
    private static String fit;
    /** 新窗口链接脚本正文（同上） */
    private static String links;
    private static String fpjs;      // 首帧护栏（browser-firstpaint.js）
    private static String cleanjs;   // 浮窗/广告过滤（browser-cleanup.js）

    /* ---------------- 页面基底 ---------------- */
    /** 用户设置的背景图 + 主题蒙版；没有图就是 null（退回纯色） */
    private android.graphics.drawable.Drawable backdrop;

    /** 候选链：直连 + 各条通道前缀，顺序即「先试谁」 */
    private java.util.List<String> chain;
    private int chainAt;

    /**
     * 主题在 onCreate 之前就先钉好。
     *
     * 设置页的「主题外观」是前端的偏好（auto / light / dark），而本页是纯原生：
     * 走这里把 uiMode 覆盖成用户选的那一档，下面三件事才会一致 ——
     *   · WebView 里页面的 {@code prefers-color-scheme}（GitHub 据此上深色皮肤）
     *   · {@code -night} 资源（窗口底色、状态栏图标明暗）
     *   · 下面自己设的顶栏 / 页面底色
     * 选 auto 时不动配置，系统本身就是权威值。
     */
    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(Theme.wrap(base));
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        /* 首帧之前先把窗口底色铺成页面底色：深色主题下这一层原来是
           AppTheme 的 windowBackground（values-night 里写的是纯白），
           冷启动会先闪一下白。 */
        CURRENT = this;
        /* 进来过浏览器 = 这一轮「点击底栏累计」直接算满：下一次点底部导航栏
           就走既有的「清除缓存」（App.bumpTabClick → App.clearAllData），
           不再为这个页面单独写一套清理逻辑。设成 0（不自动清）时前端忽略。 */
        try {
            AppStore.prefs(this, "hub_prefs").edit().putString("browser_visit", "1").apply();
        } catch (Throwable ignored) { }
        final int pageBg = Theme.pageBg(this);
        try {
            getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(pageBg));
        } catch (Throwable ignored) { }
        /* 背景图（设置页那张）当页面基底：加载中 / 打不开时看到的是自己的壁纸。
           图是前端落盘到原生那份（JsBridge.setBackdrop），这里只解码 + 蒙一层主题色
           保证正文可读；没图就是原来的纯色。 */
        backdrop = buildBackdrop();


        String url = getIntent().getStringExtra(EXTRA_URL);
        String title = getIntent().getStringExtra(EXTRA_TITLE);
        /* 默认标题跟随「界面语言」：原来写死中文，界面切成英文时这一页
           还挂着一个中文标题，就是中英混排。 */
        if (TextUtils.isEmpty(title)) {
            title = "en".equalsIgnoreCase(Theme.lang(this)) ? "Browser" : "浏览器";
        }
        if (TextUtils.isEmpty(url)) { finish(); return; }

        /* 返回键：targetSdk 36 起系统只走 OnBackInvokedDispatcher，不再调 onBackPressed。 */
        try {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        } catch (Throwable ignored) { }

        // ---- 顶部工具条 ----
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        if (backdrop != null) root.setBackground(backdrop);
        else root.setBackgroundColor(pageBg);

        /* 顶栏配色全部走 Theme：主题（深浅）+「全局透明度」一起决定它长什么样。
           以前这里写死 BAR_DARK，浅色主题下也压一条深色条，和主界面完全两个世界。 */
        final int fg = Theme.fgColor(this);
        final boolean darkUi = Theme.isDark(this);
        final String lang = Theme.lang(this);

        bar1 = new LinearLayout(this);
        bar1.setOrientation(LinearLayout.HORIZONTAL);
        bar1.setGravity(Gravity.CENTER_VERTICAL);
        bar1.setBackgroundColor(Theme.barBg(this));
        int pad = dp(12);
        bar1.setPadding(pad, dp(10), pad, dp(10));

        TextView close = new TextView(this);
        close.setText("✕");
        close.setTextColor(fg);
        close.setTextSize(18);
        close.setPadding(dp(8), dp(4), dp(16), dp(4));
        close.setOnClickListener(v -> closeToApp());
        bar1.addView(close);

        /* 最小化：把这页挂起、回到应用里（不是关闭）。
           放 ✕ 右边，两个「窗口动作」挨在一起；点它不销毁 WebView ——
           页面停在原处，回来时滚动位置和输入过的内容都还在。 */
        TextView mini = new TextView(this);
        mini.setText("▾");
        mini.setTextColor(fg);
        mini.setTextSize(18);
        mini.setPadding(dp(10), dp(2), dp(10), dp(6));
        mini.setContentDescription("最小化");
        mini.setOnClickListener(v -> minimizeToApp());
        bar1.addView(mini);

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titles.setLayoutParams(tp);

        titleView = new TextView(this);
        titleView.setText(title);
        titleView.setTextColor(fg);
        titleView.setTextSize(14);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(titleView);

        /* 地址栏：长得像一行灰字，点一下就能改 —— 换域名 / 改路径不用退出去重开。
           失焦不提交（避免手滑），只有按键盘上的「前往」才导航。 */
        addr = new android.widget.EditText(this);
        addr.setTextColor(Theme.urlColor(this));
        addr.setTextSize(10);
        addr.setSingleLine(true);
        addr.setBackground(null);
        addr.setPadding(0, dp(2), 0, dp(2));
        addr.setHint("en".equalsIgnoreCase(lang) ? "Address" : "输入网址");
        addr.setHintTextColor(Theme.urlColor(this));
        addr.setInputType(android.text.InputType.TYPE_CLASS_TEXT
                | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        addr.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_GO
                | android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        /* 地址一行、标题一行：长域名不再把标题挤成「Git…」。
           地址本身用中间省略（尾部是路径，中间省掉最难认的部分最不影响判断）。 */
        addr.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        addr.setText(url);
        addr.setSelectAllOnFocus(true);
        addr.setOnFocusChangeListener((v, has) -> {
            if (!has) {                      // 没按「前往」就走开：还原成当前地址
                addr.setText(currentUrl == null ? url : currentUrl);
                hideKeyboard();
            }
        });
        addr.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == android.view.inputmethod.EditorInfo.IME_ACTION_GO
                    || (ev != null && ev.getKeyCode() == android.view.KeyEvent.KEYCODE_ENTER)) {
                openTyped();
                return true;
            }
            return false;
        });
        titles.addView(addr);

        bar1.addView(titles);

        /* 顶栏只留「窗口动作 + 标题/地址」，右边那颗「↗ 外部打开」收进长按菜单：
           它一天用不到一次，却常驻占着 40dp 的宽度 —— 长标题正是被它挤短的。
           长按标题（或地址）就弹出「在系统浏览器打开 / 复制链接 / 重新加载」。 */
        View.OnLongClickListener pageMenu = v -> {
            showPageMenu();
            return true;
        };
        titleView.setOnLongClickListener(pageMenu);
        /* 地址栏不接管长按：那里系统自带的「选中/全选/粘贴」比我们的菜单更有用 */

        root.addView(bar1, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        /* 顶栏与网页之间一根发丝线：顶栏现在半透明，没有它页面一白就分不清边界 */
        View hairline = new View(this);
        hairline.setBackgroundColor(Theme.lineColor(this));
        root.addView(hairline, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(0.6f))));

        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setVisibility(View.GONE);
        root.addView(bar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(2)));

        /* 防护链已整体删除：应用内浏览器不再做篡改判定。 */

        // ---- WebView ----
        /* 整套配置收在 makeWebView() 里：渲染进程被回收之后要按同一套规格
         * 再做一个顶上去，写两遍必然某一边漏一样。 */
        webView = makeWebView();

        wrap = new FrameLayout(this);
        /* 崩溃重建时 makeWebView() 里会自己刷一遍，首次进来这里还没有它。
           有背景图时让这一层透出去，壁纸由 root 上的基底负责画。 */
        if (backdrop == null) wrap.setBackgroundColor(pageBg);
        else wrap.setBackgroundColor(Color.TRANSPARENT);
        wrap.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(wrap, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);

        /* targetSdk 35 起，非浮窗窗口默认被强制 edge-to-edge：不写任何 fullscreen
           标志，内容也会铺到状态栏与导航栏底下。MainActivity 本来就是全屏画、
           由前端按 insets 留白，所以那边视觉不变；本页是纯原生（一条深色顶栏 +
           WebView），没有那套补偿，铺上去会变成「顶栏被状态栏压住、网页底部被
           导航条盖住」。这里把系统栏高度补成 root 的内边距，回到 targetSdk 34
           时窗口自动躲开系统栏的样子。状态栏区域露出的是 root 的白底，配主题里的
           windowLightStatusBar=true（深色图标），可读性同旧版。 */
        root.setOnApplyWindowInsetsListener((v, ins) -> {
            android.graphics.Insets sb = ins.getInsets(
                    android.view.WindowInsets.Type.systemBars()
                            | android.view.WindowInsets.Type.displayCutout());
            int l = sb.left, t = sb.top, r = sb.right, b = sb.bottom;
            /* 值没变就别再 setPadding：否则会触发一次重新布局，insets 再派发一次，
               容易打成一个来回震荡的环。 */
            if (v.getPaddingLeft() != l || v.getPaddingTop() != t
                    || v.getPaddingRight() != r || v.getPaddingBottom() != b) {
                v.setPadding(l, t, r, b);
            }
            return ins;
        });
        root.requestApplyInsets();

        /* 下载交给应用自己的下载器：通道、落盘（Download/GitLite/）、进度通知、
           卡住换道全在 JsBridge 那一份实现里。这边原来没有任何 DownloadListener，
           网页里点下载等于什么都没发生。 */
        webView.setDownloadListener((dlUrl, ua, contentDisposition, mime, len) -> {
            String name = "download";
            try {
                if (contentDisposition != null && contentDisposition.contains("filename=")) {
                    name = contentDisposition.split("filename=")[1].replace("\"", "").trim();
                } else {
                    name = android.net.Uri.parse(dlUrl).getLastPathSegment();
                }
            } catch (Throwable ignored) { }
            JsBridge bridge = JsBridge.live();
            if (bridge != null) {
                try { bridge.enqueueWebViewDownload(dlUrl, ua, name); return; } catch (Throwable t) { }
            }
            /* 主界面没活着（理论上不会）：退回系统浏览器，至少别让点击没反应 */
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(dlUrl)));
            } catch (Throwable ignored) {
                android.widget.Toast.makeText(this, "下载启动失败", android.widget.Toast.LENGTH_SHORT).show();
            }
        });

        currentUrl = url;
        originUrl = url;
        webView.loadUrl(url);
    }

    /** 配好一个完整的 WebView（首次进入和崩溃后重建都走这一条路） */
    private WebView makeWebView() {
        WebView webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        CookieManager.getInstance().setAcceptCookie(true);
        /* 算法深色化关闭：配色已经由 browser-fit.js 逐元素接管。
           两套一起开着是两份实现在抢同一个东西 —— 系统那套在绘制阶段整页反色
           （品牌色、图片都会跟着变），而 fit 那套是逐元素贴主题色、保留品牌色；
           两套叠在一起，谁后生效都说不清。实测它也压不住白底站点（页面自己写死的
           白面照样是白的），所以这里只留 fit 一套。 */
        try {
            s.setAlgorithmicDarkeningAllowed(false);
        } catch (Throwable ignored) { }

        /* 闪白的第一个来源就是这一层：WebView 自己的默认底色是白的，页面第一帧
           还没画上来时露的就是它。现在两层一律透明 —— 底下那层永远是根布局的
           页面底色（设了背景图时是壁纸 + 蒙版），所以「加载中」看到的就是
           「页面该有的底色」，不用再按有没有壁纸分两种画法。 */
        webView.setBackgroundColor(Color.TRANSPARENT);
        if (wrap != null) wrap.setBackgroundColor(Color.TRANSPARENT);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (bar == null) return;
                bar.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
                bar.setProgress(newProgress);
            }

            @Override
            public void onReceivedTitle(WebView view, String t) {
                if (titleView != null && !TextUtils.isEmpty(t)) titleView.setText(t);
            }
            @Override
            public void onShowCustomView(View v, CustomViewCallback cb) {
                if (customView != null) { cb.onCustomViewHidden(); return; }
                customView = v;
                customCb = cb;
                if (webView != null) webView.setVisibility(View.GONE);
                if (wrap != null) {
                    wrap.addView(v, new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT));
                }
                getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }

            @Override
            public void onHideCustomView() {
                exitFullscreen();
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handle(view, request.getUrl().toString());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String u) {
                return handle(view, u);
            }

            /** 阶段 AI（四轮审计修复） B9：外链明文自动升级 https，避免降级 / MITM。
             *  升级后的 https 地址会再走一次本回调并放行，不会递归。 */
            private boolean handle(WebView view, String u) {
                if (u == null) return true;
                /* 换到新页面：换道链跟着复位，否则会把上一页的进度算到这一页头上 */
                if (u.startsWith("http://")) {
                    resetChain("https://" + u.substring(7));
                    view.loadUrl("https://" + u.substring(7));
                    return true;
                }
                if (u.startsWith("https://")) resetChain(u);
                return !u.startsWith("https://");
            }

            /**
             * 主文档打不开时的换道。
             *
             * <p>只认主文档：子资源（图片、样式）失败会走各自的兜底，替它换道
             * 反而会把页面拆成两半 —— 一半来自直连、一半来自代理，Cookie 也
             * 对不上。ERR_ABORTED 这类是用户自己点走了，不算失败。
             */
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req,
                                        android.webkit.WebResourceError err) {
                if (req == null || !req.isForMainFrame()) return;
                int code = err == null ? -1 : err.getErrorCode();
                if (code == ERROR_UNSUPPORTED_SCHEME || code == ERROR_BAD_URL
                        || code == ERROR_FILE_NOT_FOUND || code == ERROR_UNKNOWN
                        || code == -1) {
                    return;
                }
                failover();
            }

            /**
             * 渲染进程没了（为什么一定要接这个回调，见 MainActivity 同名方法
             * 里的说明）。这里按同一套规格换一个新的 WebView 重新打开当前
             * 地址；实在起不来就直接收掉，不留一张不会动的图。
             */
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                return onRendererGone(view);
            }

            /**
             * 页面开始加载：把「首帧护栏」先塞进去（见 browser-firstpaint.js）。
             *
             * <p>必须在这一步 —— onPageFinished 太晚了，那时页面自己的白色第一帧
             * 早就画出来、用户已经看见了。这里做两件事：html 底色钉成主题色并把
             * body 藏起来；顺手把配色脚本也注入进去，让它在 DOMContentLoaded
             * 就上色（而不是等到整页 load 完），上色完再放行 body。
             */
            @Override
            public void onPageStarted(WebView view, String u, android.graphics.Bitmap favicon) {
                guardFirstPaint(view);
            }

            /** 第一帧可以显示了：万一 onPageStarted 那次注入没赶上（重定向换了
                文档），这里补一次；样式节点 id 固定，重复注入不叠加。 */
            @Override
            public void onPageCommitVisible(WebView view, String u) {
                guardFirstPaint(view);
            }

            @Override
            public void onPageFinished(WebView view, String u) {
                if (addr != null && !addr.hasFocus()) addr.setText(u);
                // 记下来：崩溃重建时要回到当时正在看的那一页，而不是最初的地址
                if (!TextUtils.isEmpty(u)) currentUrl = u;
                injectAll(view);
            }
        });

        return webView;
    }

    /** 新开一页：换道链复位 */
    private void resetChain(String original) {
        originUrl = original;
        chain = null;
        chainAt = 0;
    }

    /**
     * 直连不通 → 按「下载通道管理」里的清单轮流换道，直到通了或者全试完。
     *
     * <p>为什么用下载那套通道：这里没有令牌（页面是匿名的），送进第三方前缀
     * 也不会泄露任何凭据 —— 和下载 Release 附件是同一个安全模型。顺序也跟
     * 下载一致：**直连永远第一**，只有它失败了才轮到通道。
     */
    private void failover() {
        try {
            if (originUrl == null) return;
            if (chain == null) chain = DownloadChannels.candidates(originUrl, true);
            if (chain.size() <= 1) return;            // 没配通道：保持原来的失败页
            if (chainAt + 1 >= chain.size()) {
                android.widget.Toast.makeText(this, "直连和各条通道都试过了，仍然打不开",
                        android.widget.Toast.LENGTH_LONG).show();
                return;
            }
            chainAt++;
            String next = chain.get(chainAt);
            DownloadChannels.Ch c = DownloadChannels.forUrl(next);
            android.widget.Toast.makeText(this,
                    "直连不通，换到「" + (c == null ? "直连" : c.label) + "」重试",
                    android.widget.Toast.LENGTH_SHORT).show();
            if (webView != null) webView.loadUrl(next);
        } catch (Throwable t) { }
    }

    private boolean onRendererGone(WebView dead) {
        try {
            WebView fresh = makeWebView();
            if (wrap == null) return true;
            wrap.removeView(dead);
            wrap.addView(fresh, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            webView = fresh;
            if (!TextUtils.isEmpty(currentUrl)) fresh.loadUrl(currentUrl);
            try { dead.destroy(); } catch (Throwable ignored) { }
        } catch (Throwable t) {
            finish();
        }
        return true;
    }

    /**
     * 页面加载完成后统一注入：配色适配、「新窗口链接收回当前页」、浮窗过滤。
     *
     * <p>两份都写在 assets 里，各管一件事；换页（站内跳转）会换文档，
     * 所以每个 onPageFinished 都要再来一遍。脚本自己带哨兵，重复注入不叠加。
     */
    private void injectAll(WebView view) {
        String fit = fitScript();
        if (!fit.isEmpty()) {
            view.evaluateJavascript(fit, null);
            view.evaluateJavascript("(function(){try{window.__glFit("
                    + (Theme.isDark(this) ? "'dark'" : "'light'")
                    + "," + (backdrop != null) + ");}catch(e){}})()", null);
        }
        String links = linksScript();
        if (!links.isEmpty()) view.evaluateJavascript(links, null);
        String clean = cleanScript();
        if (!clean.isEmpty()) {
            view.evaluateJavascript(clean + ";try{window.__glClean();}catch(e){}", null);
        }
    }

    /** assets 里那份「新窗口链接」脚本，只读一次 */
    private String linksScript() {
        if (links == null) links = readAsset("web/js/browser-links.js");
        return links;
    }

    /**
     * 首帧护栏 + 提前上色。两段脚本一次注入：
     *
     *   ① browser-firstpaint.js：html 底色钉成主题色、body 藏起来、挂 3 秒兜底；
     *   ② browser-fit.js + 一段引导：DOMContentLoaded 就调 __glFit（上色完由
     *      fit 自己调 __glReveal 放行）—— 不等 onPageFinished 的整页 load。
     *
     * 引导里同时挂 load：DOMContentLoaded 被阻塞脚本卡住时，整份加载完照样上色。
     * 两个脚本各自带哨兵（__glFpOn / __glFitV / __glBootFit），重复注入不叠加。
     */
    private void guardFirstPaint(WebView view) {
        if (view == null) return;
        final String mode = Theme.isDark(this) ? "dark" : "light";
        final boolean seeThrough = backdrop != null;
        String fp = firstPaintScript();
        if (!fp.isEmpty()) {
            view.evaluateJavascript(fp + ";try{window.__glFirstPaint('" + mode + "',"
                    + seeThrough + ");}catch(e){}", null);
        }
        String fit = fitScript();
        if (fit.isEmpty()) return;
        String run = "try{window.__glFit('" + mode + "'," + seeThrough + ");}catch(e){}";
        String boot = ";try{if(!window.__glBootFit){window.__glBootFit=1;"
                + "var __glGo=function(){" + run + "};"
                + "if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',__glGo);"
                + "else __glGo();"
                + "window.addEventListener('load',__glGo);}}catch(e){}";
        view.evaluateJavascript(fit + boot, null);
        /* 浮窗过滤也提前装上：它要在「下载 App 条 / 二维码浮窗」出现之前就盯着 DOM。
           放到下一个 tick 再跑整页扫描 —— 先把配色与放行做完，别抢首帧。 */
        String clean = cleanScript();
        if (!clean.isEmpty()) {
            view.evaluateJavascript(clean + ";setTimeout(function(){try{window.__glClean();}catch(e){}},0)",
                    null);
        }
    }

    /** assets 里那份「浮窗 / 广告位」过滤脚本，只读一次 */
    private String cleanScript() {
        if (cleanjs != null) return cleanjs;
        cleanjs = readAsset("web/js/browser-cleanup.js");
        return cleanjs;
    }

    /** assets 里那份首帧护栏脚本，只读一次 */
    private String firstPaintScript() {
        if (fpjs != null) return fpjs;
        fpjs = readAsset("web/js/browser-firstpaint.js");
        return fpjs;
    }

    /** assets 里那份配色适配脚本，只读一次 */
    private String fitScript() {
        if (fit != null) return fit;
        fit = readAsset("web/js/browser-fit.js");
        return fit;
    }

    private String readAsset(String path) {
        try (java.io.InputStream in = getAssets().open(path)) {
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toString("UTF-8");
        } catch (Throwable t) {
            return "";
        }
    }

    /** 地址栏里敲的地址 → 导航；没写协议按 https 走（http 明文现在基本被拒） */
    private void openTyped() {
        if (addr == null || webView == null) return;
        String raw = addr.getText() == null ? "" : addr.getText().toString().trim();
        if (raw.isEmpty()) return;
        if (!raw.contains("://")) raw = "https://" + raw;
        addr.clearFocus();
        hideKeyboard();
        resetChain(raw);
        currentUrl = raw;
        addr.setText(raw);
        webView.loadUrl(raw);
    }

    private void hideKeyboard() {
        if (addr == null) return;
        try {
            android.view.inputmethod.InputMethodManager im =
                    (android.view.inputmethod.InputMethodManager)
                            getSystemService(INPUT_METHOD_SERVICE);
            if (im != null) im.hideSoftInputFromWindow(addr.getWindowToken(), 0);
        } catch (Throwable ignored) { }
    }

    /** 顶栏容器：onResume 时按最新的主题/透明度重刷一次配色 */
    private LinearLayout bar1;
    /** 长按标题弹出的那一层（null = 没开）：要能被返回键先收掉 */
    private View pageMenuScrim;

    /* ================= 页面基底（背景图） ================= */

    /**
     * 把设置里的背景图铺成页面基底，上面压一层主题色蒙版。
     *
     * <p>为什么在这里而不是让 WebView 透明就完事：WebView 自己会画一块
     * 不透明底色（`pageBg`），壁纸根本透不出来；所以有条件时把 WebView
     * 与 wrap 都改成透明，由 root 上的这一层负责出图。
     *
     * <p>蒙版浓度按明暗各一档：太浓显得糊，太淡正文压不住。
     */
    private android.graphics.drawable.Drawable buildBackdrop() {
        try {
            java.io.File f = JsBridge.backdropFile(this);
            if (f == null || !f.exists() || f.length() == 0) return null;
            android.graphics.BitmapFactory.Options o = new android.graphics.BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            android.graphics.BitmapFactory.decodeFile(f.getAbsolutePath(), o);
            if (o.outWidth <= 0) return null;
            int target = getResources().getDisplayMetrics().widthPixels;
            int sample = 1;
            while (o.outWidth / (sample * 2) >= target) sample *= 2;
            o.inJustDecodeBounds = false;
            o.inSampleSize = sample;
            android.graphics.Bitmap bmp =
                    android.graphics.BitmapFactory.decodeFile(f.getAbsolutePath(), o);
            if (bmp == null) return null;
            android.graphics.drawable.Drawable img =
                    new android.graphics.drawable.BitmapDrawable(getResources(), bmp);
            int scrim = Theme.veilColor(this);
            return new android.graphics.drawable.LayerDrawable(new android.graphics.drawable.Drawable[]{
                    img, new android.graphics.drawable.ColorDrawable(scrim)});
        } catch (Throwable t) {
            return null;
        }
    }

    private int dp(float v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    /**
     * 长按标题弹出的三件事：在系统浏览器打开 / 复制链接 / 重新加载。
     *
     * <p>原来「↗ 外部打开」是顶栏上一颗常驻按钮，代价是标题与地址每家少 40dp。
     * 收进菜单后顶栏只剩「✕ ▾ 标题/地址」，长网址能多显示六七个字符。
     *
     * <p><b>样式跟随全局</b>：早先用的是系统 {@code PopupMenu} —— 白底黑字、方角、
     * 和这套玻璃面是两个世界。现在自己搭一层：遮罩 + 底部卡片（面 × 1.31 的浓度、
     * 圆角 20dp、发丝描边、投影），行文字用顶栏同一支前景色，按压反馈是圆角高亮。
     * 整页换成浅色主题时这套自然跟着变（颜色全从 {@link Theme} 取）。
     */
    private void showPageMenu() {
        if (webView == null || pageMenuScrim != null) return;
        final String url = webView.getUrl();
        final boolean en = "en".equalsIgnoreCase(Theme.lang(this));
        final int fg = Theme.fgColor(this);
        final int muted = Theme.urlColor(this);

        android.widget.FrameLayout scrim = new android.widget.FrameLayout(this);
        scrim.setBackgroundColor(0x66000000);
        scrim.setOnClickListener(v -> dismissPageMenu());

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(8), dp(6), dp(8), dp(8));
        android.graphics.drawable.GradientDrawable shape = new android.graphics.drawable.GradientDrawable();
        shape.setCornerRadius(dp(20));
        shape.setColor(Theme.menuColor(this));              // 比顶栏厚一档，且有可读性下限
        shape.setStroke(Math.max(1, dp(0.8f)), Theme.lineColor(this));
        card.setBackground(shape);
        card.setElevation(dp(18));

        /* 卡片头：当前站点。让人知道这菜单是「对哪一页」操作的 */
        TextView head = new TextView(this);
        try { head.setText(android.net.Uri.parse(url).getHost()); } catch (Throwable ignored) { }
        if (TextUtils.isEmpty(head.getText())) head.setText(en ? "This page" : "当前页面");
        head.setTextColor(muted);
        head.setTextSize(11);
        head.setSingleLine(true);
        head.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        head.setPadding(dp(14), dp(10), dp(14), dp(8));
        card.addView(head);

        card.addView(menuRow(en ? "Open in browser" : "在系统浏览器打开", fg, () -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)));
            } catch (Throwable ignored) { }
        }));

        card.addView(menuRow(en ? "Copy link" : "复制链接", fg, () -> {
            try {
                android.content.ClipboardManager cm = (android.content.ClipboardManager)
                        getSystemService(CLIPBOARD_SERVICE);
                if (cm != null && url != null) {
                    cm.setPrimaryClip(android.content.ClipData.newPlainText("url", url));
                    android.widget.Toast.makeText(this, en ? "Link copied" : "链接已复制",
                            android.widget.Toast.LENGTH_SHORT).show();
                }
            } catch (Throwable ignored) { }
        }));

        card.addView(menuRow(en ? "Reload" : "重新加载", fg, () -> {
            try { webView.reload(); } catch (Throwable ignored) { }
        }));

        android.widget.FrameLayout.LayoutParams lp = new android.widget.FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.gravity = Gravity.BOTTOM;
        lp.leftMargin = dp(12);
        lp.rightMargin = dp(12);
        lp.bottomMargin = dp(16);
        scrim.addView(card, lp);

        ((ViewGroup) findViewById(android.R.id.content)).addView(scrim,
                new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT));
        pageMenuScrim = scrim;

        /* 进场：遮罩淡入 + 卡片从下抬 24dp。和前端 sheet 的 rise 一样，不弹跳 */
        scrim.setAlpha(0f);
        card.setTranslationY(dp(24));
        scrim.animate().alpha(1f).setDuration(140).start();
        card.animate().translationY(0f).setDuration(180).start();
    }

    /** 菜单里的一行：圆角按压反馈 + 主题前景色 */
    private TextView menuRow(String label, int fg, Runnable action) {
        TextView row = new TextView(this);
        row.setText(label);
        row.setTextColor(fg);
        row.setTextSize(15);
        row.setPadding(dp(14), dp(13), dp(14), dp(13));
        android.graphics.drawable.GradientDrawable pressed = new android.graphics.drawable.GradientDrawable();
        pressed.setCornerRadius(dp(14));
        pressed.setColor(Theme.isDark(this) ? 0x1FFFFFFF : 0x12000000);
        android.graphics.drawable.StateListDrawable sl = new android.graphics.drawable.StateListDrawable();
        sl.addState(new int[]{android.R.attr.state_pressed}, pressed);
        sl.addState(new int[0], new android.graphics.drawable.ColorDrawable(0x00000000));
        row.setBackground(sl);
        row.setOnClickListener(v -> { dismissPageMenu(); action.run(); });
        return row;
    }

    private void dismissPageMenu() {
        final View scrim = pageMenuScrim;
        pageMenuScrim = null;
        if (scrim == null) return;
        scrim.animate().alpha(0f).setDuration(120).withEndAction(() -> {
            if (scrim.getParent() instanceof ViewGroup) {
                ((ViewGroup) scrim.getParent()).removeView(scrim);
            }
        }).start();
    }

    /* ================= 最小化 / 回到浏览器 ================= */

    /** 挂起本页、回到应用里。不 finish：WebView 连同页面状态一起留在后台。 */
    private void minimizeToApp() {
        suspended = true;
        try {
            Intent i = new Intent(this, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            overridePendingTransition(0, 0);
        } catch (Throwable t) {
            /* 拉不起来（极少见）就当作没按过，留在浏览器里比黑屏好 */
            suspended = false;
        }
    }

    /** 真正关掉，并回到应用里。
     *  本页在独立任务里，直接 finish 会掉回桌面，所以先把 MainActivity 叫到前台。
     *  关闭 ≠ 挂起：关了就清 existing 状态，主界面的「回到浏览器」也随之消失。 */
    private void closeToApp() {
        suspended = false;
        try {
            Intent i = new Intent(this, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            overridePendingTransition(0, 0);
        } catch (Throwable ignored) { }
        finish();
        overridePendingTransition(0, 0);
    }

    @Override
    protected void onResume() {
        super.onResume();
        suspended = false;   // 又看得见了，主界面的回跳按钮该收起来
        /* 菜单是临时层：回到前台时不该还挂着 */
        dismissPageMenu();
        /* 单实例窗口：用户回主界面把主题/透明度改了再回来，这一页不会重建，
           配色得当场重读一遍，否则顶栏还停在旧数值上。 */
        applyBarSkin();
    }

    /** 顶栏这套配色（深浅 + 全局透明度 + 界面语言）重新落一遍：幂等，随时可调 */
    private void applyBarSkin() {
        if (bar1 == null) return;
        try {
            bar1.setBackgroundColor(Theme.barBg(this));
            final int fg = Theme.fgColor(this);
            final int url = Theme.urlColor(this);
            paintBarText(bar1, fg, url);
            if (addr != null) addr.setHintTextColor(url);
        } catch (Throwable ignored) { }

    }

    /** 把顶栏里所有文字刷成主题色：正文 fg，地址行用 muted 一档 */
    private void paintBarText(View v, int fg, int url) {
        if (v == null) return;
        if (v instanceof TextView) {
            ((TextView) v).setTextColor(v == addr ? url : fg);
            return;
        }
        if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup) v;
            for (int i = 0; i < g.getChildCount(); i++) paintBarText(g.getChildAt(i), fg, url);
        }
    }

    /** 同一个任务里的再次启动（singleTask）。
     *  带地址 = 用户点了新链接 → 换页；不带地址 = 只是把窗口叫回前台 → 什么都不做，
     *  这正是不丢内容的关键。 */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        suspended = false;
        if (intent == null) return;
        String u = intent.getStringExtra(EXTRA_URL);
        if (TextUtils.isEmpty(u) || webView == null) return;
        if (!TextUtils.isEmpty(currentUrl) && u.equals(currentUrl)) return;
        currentUrl = u;
        resetChain(u);
        if (addr != null) addr.setText(u);
        try { webView.loadUrl(u); } catch (Throwable ignored) { }
    }

    /** 返回键的处理体（由 onCreate 里注册的 OnBackInvokedCallback 调用） */
    private void handleBack() {
        if (pageMenuScrim != null) {        // 菜单开着：返回先收菜单
            dismissPageMenu();
            return;
        }
        if (customView != null) {           // 视频全屏中：先退出全屏
            exitFullscreen();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            closeToApp();
        }
    }

    private void exitFullscreen() {
        if (customView == null) return;
        View v = customView;
        customView = null;
        if (v.getParent() instanceof ViewGroup) ((ViewGroup) v.getParent()).removeView(v);
        if (customCb != null) customCb.onCustomViewHidden();
        customCb = null;
        if (webView != null) webView.setVisibility(View.VISIBLE);
        getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    @Override
    protected void onDestroy() {
        /* 这里不再单独清缓存：进来时已经把「点击底栏累计」置成满一轮
           （见 onCreate 的 browser_visit），下一次点底部导航栏就由既有的
           「清除缓存」把 WebView 缓存、表单、前进后退记录一起清掉 ——
           一份实现，界面上的「还差几下」也对得上。 */
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        chain = null;
        originUrl = null;
        if (CURRENT == this) CURRENT = null;
        suspended = false;      // 真关了：主界面那枚「回到浏览器」不再有意义
        super.onDestroy();
    }
}
