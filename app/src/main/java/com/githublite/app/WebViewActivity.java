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

    /* ---------------- 整页翻译 ---------------- */
    /** 正在打开的那一页（JsBridge 把译文送回来时要找它）。同时只可能有一个。 */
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
    /** 注入脚本的正文（assets 里读一次，之后复用） */
    private static String injected;
    /** 配色适配脚本正文（同上） */
    private static String fit;
    /** 新窗口链接脚本正文（同上） */
    private static String links;
    private static String fpjs;      // 首帧护栏（browser-firstpaint.js）
    private static String cleanjs;   // 浮窗/广告过滤（browser-cleanup.js）
    private TextView trBtn;

    /* ---------------- 页面基底 ---------------- */
    /** 用户设置的背景图 + 主题蒙版；没有图就是 null（退回纯色） */
    private android.graphics.drawable.Drawable backdrop;

    static WebViewActivity current() {
        return CURRENT;
    }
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

        /* 整页翻译：点了把这一页的正文翻成设置里的目标语言，再点一次还原。
           翻译本身在主界面那份 translate.js 里做（引擎/Key/顺序只有一份实现），
           这里只负责收集正文、送回译文（见 assets/web/js/browser-translate.js）。 */
        trBtn = new TextView(this);
        trBtn.setTextColor(fg);
        trBtn.setTextSize(14);
        trBtn.setPadding(dp(12), dp(4), dp(4), dp(4));
        trBtn.setOnClickListener(v -> toggleTranslate());
        setTrState(false);          // 默认「译」，不带底色
        bar1.addView(trBtn);

        TextView external = new TextView(this);
        external.setText("↗");
        external.setTextColor(fg);
        external.setTextSize(16);
        external.setPadding(dp(16), dp(4), dp(4), dp(4));
        external.setOnClickListener(v -> {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW,
                        android.net.Uri.parse(webView.getUrl()));
                startActivity(i);
            } catch (Exception ignored) { }
        });
        bar1.addView(external);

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
        webView.addJavascriptInterface(new TrBridge(), "GitLiteTr");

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
                /* 整页翻译脚本也在这里先注入一次（《翻译规则》「注入时机」：
                   onPageStarted + onPageFinished）。脚本自己等 DOMContentLoaded、
                   自带哨兵，提前注入不会抢首帧，重复注入也不叠加。 */
                String tr = injectScript();
                if (!tr.isEmpty()) {
                    try { view.evaluateJavascript(tr, null); } catch (Throwable ignored) { }
                }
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
                /* 新的一页：注入整页翻译脚本，并把按钮复位成「译」。
                   每个文档都要注入一次（站内跳转换了文档，上一份脚本就没了）。 */
                setTrState(false);
                trEngineTold = false;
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

    /* ================= 整页翻译 ================= */

    /** assets 里那份注入脚本，只读一次 */
    private String injectScript() {
        if (injected == null) injected = readAsset("web/js/browser-translate.js");
        return injected;
    }

    /**
     * 页面加载完成后统一注入：整页翻译、配色适配、「新窗口链接收回当前页」。
     *
     * <p>三份都写在 assets 里，各管一件事；换页（站内跳转）会换文档，
     * 所以每个 onPageFinished 都要再来一遍。脚本自己带哨兵，重复注入不叠加。
     */
    private void injectAll(WebView view) {
        String js = injectScript();
        if (!js.isEmpty()) view.evaluateJavascript(js, null);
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

    /**
     * 「译 / 原」：一次翻整页，再点一次还原。
     *
     * <p>以前这里只发一句 `if(window.__glTr)window.__glTr.toggle()` 就完了：
     * 页面还没注入（onPageFinished 没到、换页途中、脚本被 CSP 之类挡掉）时
     * `__glTr` 根本不存在，那个 if 静静跳过 —— 表现就是「点了没反应」，
     * 而且按钮文字也不动，用户完全不知道发生了什么。
     *
     * <p>现在三件事：先改按钮（点了立刻有反馈）→ 注入并调 toggle
     * → 回执确认 `__glTr` 真的在（不在就补注入重试一次，仍不行给一句人话）。
     */
    private void toggleTranslate() {
        if (webView == null) return;
        final boolean want = !trOn;
        setTrState(want);           // 点了就有反应，不等页面回执
        runToggle(want, 1);
    }

    private void runToggle(final boolean want, final int attempt) {
        final WebView v = webView;
        if (v == null) return;
        String js = injectScript();
        if (!js.isEmpty()) v.evaluateJavascript(js, null);
        v.evaluateJavascript("(function(){try{if(window.__glTr){window.__glTr.toggle();"
                + "return 'ok';}}catch(e){}return 'no';})()", value -> {
            boolean ok = value != null && value.contains("ok");
            if (ok || !want) return;
            if (attempt < 2) {
                if (webView != null) webView.postDelayed(() -> runToggle(want, attempt + 1), 320);
                return;
            }
            setTrState(false);
            android.widget.Toast.makeText(this, "这一页暂时翻不了：翻译脚本没装上，重新加载页面再试",
                    android.widget.Toast.LENGTH_SHORT).show();
        });
    }

    /** 顶栏容器：onResume 时按最新的主题/透明度重刷一次配色 */
    private LinearLayout bar1;
    /** 翻译当前是开还是关：重刷配色时要把底色也一起带上 */
    private boolean trOn = false;

    /** 这一页已经报过「用哪个引擎」的提示没有：一次就够，不必每批都弹 */
    private boolean trEngineTold = false;

    /**
     * translate.js 算完的译文送到页面里落地（由 JsBridge.trBrowserResult 调）。
     *
     * <p>{@code enginesJson} 是这一批实际干活的引擎（`["baidu"]`），空数组表示一条都没翻成。
     * 第一批发回来时弹一次提示：让用户当场知道是自己填的 Key 在翻，
     * 还是已经退到 MyMemory 兜底 —— 以前这块完全没提示，很容易误判成「Key 没被用上」。
     */
    void deliverTranslation(String batchId, String resultsJson, String enginesJson) {
        if (webView == null || batchId == null) return;
        if (!trEngineTold) {
            trEngineTold = true;
            String tip = engineTip(enginesJson);
            if (tip != null) {
                runOnUiThread(() -> android.widget.Toast.makeText(this, tip,
                        android.widget.Toast.LENGTH_SHORT).show());
            }
        }
        final String js = "window.__glApply&&window.__glApply("
                + org.json.JSONObject.quote(batchId) + ","
                + (resultsJson == null || resultsJson.isEmpty() ? "[]" : resultsJson) + ")";
        runOnUiThread(() -> {
            if (webView != null) {
                try { webView.evaluateJavascript(js, null); } catch (Throwable ignored) { }
            }
        });
    }

    /** 把 `["baidu"]` 翻成人话：`整页翻译 · 百度` / `整页翻译没翻成，检查引擎密钥` */
    private String engineTip(String enginesJson) {
        String names = "";
        try {
            org.json.JSONArray a = new org.json.JSONArray(enginesJson == null ? "[]" : enginesJson);
            for (int i = 0; i < a.length(); i++) {
                String k = a.optString(i, "");
                String n;
                if ("baidu".equals(k)) n = "百度";
                else if ("deepl".equals(k)) n = "DeepL";
                else if ("mymemory".equals(k)) n = "MyMemory";
                else continue;
                names = names.isEmpty() ? n : names + " / " + n;
            }
        } catch (Throwable ignored) { }
        if (names.isEmpty()) return null;      // 这一批没有成果：不弹（多半是还在排队）
        return "整页翻译 · " + names;
    }

    /** 页面里的 GitLiteTr：请求翻译 / 上报状态 */
    private final class TrBridge {
        @android.webkit.JavascriptInterface
        public void request(final String id, final String textsJson) {
            JsBridge b = JsBridge.live();
            if (b == null) return;          // 主界面没了：这一批就当失败，页面留原文
            b.trBrowserBatch(id, textsJson);
        }

        @android.webkit.JavascriptInterface
        public void state(final String st) {
            runOnUiThread(() -> {
                if ("empty".equals(st)) {
                    setTrState(false);
                    android.widget.Toast.makeText(WebViewActivity.this,
                            "这一页没有可翻的正文", android.widget.Toast.LENGTH_SHORT).show();
                } else if ("fail".equals(st)) {
                    /* 按钮状态交给页面自己收（它还在重试/已停），这里只说一句为什么没变化 */
                    android.widget.Toast.makeText(WebViewActivity.this,
                            "没翻成：引擎没返回译文，检查密钥或额度",
                            android.widget.Toast.LENGTH_SHORT).show();
                } else {
                    setTrState("on".equals(st));
                }
            });
        }
    }

    /**
     * 翻译按钮的开关外观：关着是「译」、透明底；开着是「原」，带一层浅底。
     *
     * <p>只改文字的话「这一页翻了没翻」要靠读字猜 —— 加上底色，一眼能看出状态。
     * 底色跟着顶栏走：深色顶栏压白 20%，浅色顶栏压黑 8%（白底上再压白就看不见了）。
     */
    private void setTrState(boolean on) {
        trOn = on;
        if (trBtn == null) return;
        trBtn.setText(on ? ("en".equalsIgnoreCase(Theme.lang(this)) ? "EN" : "原")
                : ("en".equalsIgnoreCase(Theme.lang(this)) ? "TR" : "译"));
        android.graphics.drawable.GradientDrawable g = new android.graphics.drawable.GradientDrawable();
        g.setCornerRadius(dp(10));
        g.setColor(on ? (Theme.isDark(this) ? 0x33FFFFFF : 0x14000000) : 0x00000000);
        trBtn.setBackground(g);
    }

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
            int scrim = Theme.isDark(this) ? 0xD90D1117 : 0xE6FFFFFF;
            return new android.graphics.drawable.LayerDrawable(new android.graphics.drawable.Drawable[]{
                    img, new android.graphics.drawable.ColorDrawable(scrim)});
        } catch (Throwable t) {
            return null;
        }
    }

    private int dp(float v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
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
            setTrState(trOn);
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
