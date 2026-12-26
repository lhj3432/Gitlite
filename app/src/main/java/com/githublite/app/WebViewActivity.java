package com.githublite.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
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
    private TextView urlView;
    private FrameLayout wrap;
    // 视频全屏（同 MainActivity：不接回调，点全屏按钮就没反应）
    private View customView;
    private WebChromeClient.CustomViewCallback customCb;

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
        final int pageBg = Theme.pageBg(this);
        try {
            getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(pageBg));
        } catch (Throwable ignored) {
        }


        String url = getIntent().getStringExtra(EXTRA_URL);
        String title = getIntent().getStringExtra(EXTRA_TITLE);
        if (TextUtils.isEmpty(title)) title = "浏览器";
        if (TextUtils.isEmpty(url)) { finish(); return; }

        /* 返回键：targetSdk 36 起系统只走 OnBackInvokedDispatcher，不再调 onBackPressed。 */
        try {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        } catch (Throwable ignored) { }

        // ---- 顶部工具条 ----
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(pageBg);

        LinearLayout bar1 = new LinearLayout(this);
        bar1.setOrientation(LinearLayout.HORIZONTAL);
        bar1.setGravity(Gravity.CENTER_VERTICAL);
        bar1.setBackgroundColor(Theme.barBg(this));
        int pad = dp(12);
        bar1.setPadding(pad, dp(10), pad, dp(10));

        TextView close = new TextView(this);
        close.setText("✕");
        close.setTextColor(Color.WHITE);
        close.setTextSize(18);
        close.setPadding(dp(8), dp(4), dp(16), dp(4));
        close.setOnClickListener(v -> finish());
        bar1.addView(close);

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titles.setLayoutParams(tp);

        titleView = new TextView(this);
        titleView.setText(title);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(14);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(titleView);

        urlView = new TextView(this);
        urlView.setTextColor(Theme.urlColor(this));
        urlView.setTextSize(10);
        urlView.setSingleLine(true);
        urlView.setEllipsize(TextUtils.TruncateAt.END);
        urlView.setText(url);
        titles.addView(urlView);

        bar1.addView(titles);

        TextView external = new TextView(this);
        external.setText("↗");
        external.setTextColor(Color.WHITE);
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
        /* 崩溃重建时 makeWebView() 里会自己刷一遍，首次进来这里还没有它 */
        wrap.setBackgroundColor(pageBg);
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

        currentUrl = url;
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
        /* 算法深色化跟着主题走，而不是恒关。
           本页打开的是**别人的**页面：github.com 自己有深色皮肤（靠
           prefers-color-scheme，见 attachBaseContext 里的 uiMode 覆盖），
           对这类页面算法深色化不会重复反色 —— Chromium 只在页面没有深色
           支持时才动它；而 raw 文件、纯文本、第三方说明页这类没写深色的，
           就靠它强制反转成深色，不至于在深色主题下突然白一块。 */
        try {
            s.setAlgorithmicDarkeningAllowed(Theme.isDark(this));
        } catch (Throwable ignored) {
        }

        /* 深色下这一层最容易闪：WebView 自己的默认底色是白的，页面第一帧还没
           画上来时露的就是它。铺成页面底色后，加载过程是「深色 → 深色」。 */
        final boolean dark = Theme.isDark(this);
        webView.setBackgroundColor(dark ? Theme.PAGE_DARK : Theme.PAGE_LIGHT);
        if (wrap != null) {
            wrap.setBackgroundColor(dark ? Theme.PAGE_DARK : Theme.PAGE_LIGHT);
        }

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
                if (u.startsWith("http://")) {
                    view.loadUrl("https://" + u.substring(7));
                    return true;
                }
                return !u.startsWith("https://");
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

            @Override
            public void onPageFinished(WebView view, String u) {
                if (urlView != null) urlView.setText(u);
                // 记下来：崩溃重建时要回到当时正在看的那一页，而不是最初的地址
                if (!TextUtils.isEmpty(u)) currentUrl = u;
            }
        });

        return webView;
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
            com.githublite.app.Diag.caught(com.githublite.app.Diag.NATIVE, t);
            finish();
        }
        return true;
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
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
            finish();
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
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
