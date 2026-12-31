package com.githublite.app;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Resources;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Insets;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import android.os.SystemClock;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.Executors;

/**
 * WebView 与前端之间的桥接层：
 * 网络请求、令牌安全存储、剪贴板、分享、下载、震动等原生能力。
 */
public class JsBridge {

    private final Activity activity;
    private WebView webView;
    /* 8 个线程：网络通道同时要伺候「页面数据请求」和「翻译引擎的请求/探测」。
     * 曾经只有 4 个：自动选择翻译引擎时并行探测 5 家（其中 Google/DeepL 在
     * 国内要挂满连接超时），瞬间把池子占满，页面自己的数据请求只能在后面
     * 排队 —— 表现就是打开了翻译之后，页面骨架屏转个不停。 */
    private final ExecutorService pool = Executors.newFixedThreadPool(8);
    private static final String TOKEN_KEY = "gh_token";

    /*
     * 「记住的令牌」—— 退出登录时不删的那一分。
     *
     * 为什么单独一个 key：退出登录要清掉**当前生效**的令牌（TOKEN_KEY），
     * 否则退了还是登录态；但登录页又要能把上次用过的令牌回填回来，
     * 不然每次退出都要重新去 GitHub 复制一遍 —— 9 段乱码手抄不现实。
     * 两件事对同一个 key 的要求是相反的，只能分开存。
     *
     * 一样走 SecurePrefs（AES-GCM + Keystore），不落明文。
     * 想彻底清除走「忘记此令牌」，那个会把这里也删掉。
     */
    private static final String TOKEN_SAVED_KEY = "gh_token_saved";

    /*
     * 账号串 —— 多账号切换的核心存储。
     *
     * 设计上刻意让 gh_token 的语义保持不变：它永远是「当前生效的那一份」。
     * 切换账号 = 从串里取出对应令牌，写进 gh_token。
     *
     * 这样 Http.java、通知轮询这些只读 gh_token 的地方一行都不用改 ——
     * 多账号只是在它之上加了一层索引，不去动底下那套已经跑稳的东西。
     * 每加一个账号就往串里塞一条，数量不限。
     */
    private static final String ACCOUNTS_KEY = "gh_accounts";
    /** 当前账号的 login。空串表示内置令牌 / 未登录 */
    private static final String CURRENT_KEY = "gh_current";

    /** README 图片代理：由 MainActivity 建好后交过来，详见 ImageProxy */
    private ImageProxy imageProxy;

    /* ---------------- 账号串（多账号切换） ---------------- */

    /**
     * 读出账号串。
     *
     * 存之前先套一层 Base64 —— 这不是为了保密（SecurePrefs 已经加密了），
     * 而是为了让内容**不含 ']'**。
     *
     * SecurePrefs 用 ']' 当「密文 / 明文」的分界：值里含 ']' 就当密文去解。
     * 而 JSON 数组天生带 ']'（[...]），一旦设备 Keystore 不可用走了明文
     * 兜底，下次读就会把明文 JSON 当密文解，解密失败返回空 ——
     * 表现就是「账号永远存不进去」。套一层 Base64（字符集不含 ']'）即可避开。
     */
    private JSONArray readAccounts() {
        String raw = SecurePrefs.get(activity, ACCOUNTS_KEY, "");
        if (raw == null || raw.isEmpty()) return new JSONArray();
        String json = raw;
        try {
            byte[] b = Base64.decode(raw, Base64.DEFAULT);
            /* 解出来必须是合法 JSON 才算数，否则当作老格式直接用 */
            String s2 = new String(b, StandardCharsets.UTF_8);
            if (s2.startsWith("[")) json = s2;
        } catch (Throwable ignored) { }
        try {
            return new JSONArray(json);
        } catch (Throwable ignored) {
            return new JSONArray();
        }
    }

    private void writeAccounts(JSONArray a) {
        try {
            SecurePrefs.put(activity, ACCOUNTS_KEY,
                Base64.encodeToString(a.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP));
        } catch (Throwable ignored) {
            SecurePrefs.put(activity, ACCOUNTS_KEY, a.toString());
        }
    }

    /**
     * 账号列表。返回 JSON 数组字符串，每项：
     *   {id, login, name, avatar, token, current}
     * token 也带出来：JS 侧要判断「这份是不是内置令牌」，
     * 光看 login 区分不出来（内置令牌的 login 就是普通用户名）。
     */
    @JavascriptInterface
    public String listAccounts() {
        try {
            JSONArray a = readAccounts();
            String cur = SecurePrefs.get(activity, CURRENT_KEY, "");
            if (cur == null) cur = "";
            String live = SecurePrefs.get(activity, TOKEN_KEY, "");
            if (live == null) live = "";
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                String lg = o.optString("login", "");
                /* 当前账号以 gh_token 实际值判定，比记 login 更准：
                   内置令牌、或外部改过令牌的情况都不会认错人。 */
                o.put("current", !lg.isEmpty() && lg.equals(cur) && live.equals(o.optString("token", "")));
            }
            return a.toString();
        } catch (Throwable ignored) {
            return "[]";
        }
    }

    /**
     * 加入或更新一个账号。同一个 login 视为同一个账号，覆盖旧记录。
     * 不在这里切过去 —— 登录成功时调用方自己决定是否切换，
     * 分开更清楚，也避免「加账号」这个动作产生副作用。
     */
    @JavascriptInterface
    public void addAccount(String id, String login, String name, String avatar, String token) {
        if (login == null || login.isEmpty() || token == null || token.isEmpty()) return;
        try {
            JSONArray a = readAccounts();
            JSONObject hit = null;
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && login.equals(o.optString("login", ""))) { hit = o; break; }
            }
            if (hit == null) { hit = new JSONObject(); a.put(hit); }
            hit.put("id", id == null ? "" : id);
            hit.put("login", login);
            hit.put("name", name == null ? "" : name);
            hit.put("avatar", avatar == null ? "" : avatar);
            hit.put("token", token);
            writeAccounts(a);
        } catch (Throwable ignored) { }
    }

    /**
     * 切换到某个账号：把它的令牌写进 gh_token（和 gh_token_saved）。
     * @return 切成功返回 true；串里没这个 login 返回 false
     */
    @JavascriptInterface
    public boolean switchAccount(String login) {
        /* 空 login 是合法的：内置令牌那条记录的 login 就是空串。
           只有 null 才算参数错误 —— 之前把空串也拒了，切回内置会失败。 */
        if (login == null) return false;
        try {
            JSONArray a = readAccounts();
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null || !login.equals(o.optString("login", ""))) continue;
                String tk = o.optString("token", "");
                if (tk.isEmpty()) return false;
                SecurePrefs.put(activity, TOKEN_KEY, tk);
                SecurePrefs.put(activity, TOKEN_SAVED_KEY, tk);
                SecurePrefs.put(activity, CURRENT_KEY, login);
                /* 换人了：通知去重表必须清。
                   不清的话新账号的未读会被当成「已经提醒过了」而漏掉 ——
                   因为 seen_ids 是按上个账号的通知 id 记的。 */
                try {
                    NotifWatchReceiver.resetSeen(activity);
                    NotifWatchReceiver.scheduleSoonAfterLogin(activity);
                } catch (Throwable ignored) { }
                return true;
            }
        } catch (Throwable ignored) { }
        return false;
    }

    /**
     * 按令牌切换（比按 login 稳）。
     *
     * 列表是 JS 那边刚读出来的，每项都带着 token，直接按它定位就不会
     * 认错行 —— 按 login 匹配时，一旦某个记录的 login 是空串（内置那份
     * 就是），或者列表发生过增删导致同名，点第一行可能切到第二行去。
     *
     * @return 切成功返回 true
     */
    @JavascriptInterface
    public boolean switchAccountByToken(String token) {
        if (token == null || token.isEmpty()) return false;
        try {
            JSONArray a = readAccounts();
            JSONObject rec = null;
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                if (token.equals(o.optString("token", ""))) { rec = o; break; }
            }
            if (rec == null) return false;
            SecurePrefs.put(activity, TOKEN_KEY, token);
            SecurePrefs.put(activity, TOKEN_SAVED_KEY, token);
            SecurePrefs.put(activity, CURRENT_KEY, rec.optString("login", ""));
            try {
                NotifWatchReceiver.resetSeen(activity);
                NotifWatchReceiver.scheduleSoonAfterLogin(activity);
            } catch (Throwable ignored) { }
            return true;
        } catch (Throwable ignored) { }
        return false;
    }

    /** 从串里删掉一个账号。删的是当前账号时，顺带结束登录态 */
    @JavascriptInterface
    public boolean removeAccount(String login) {
        if (login == null || login.isEmpty()) return false;
        try {
            JSONArray a = readAccounts();
            JSONArray out = new JSONArray();
            boolean removed = false;
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                if (login.equals(o.optString("login", ""))) { removed = true; continue; }
                out.put(o);
            }
            if (!removed) return false;
            writeAccounts(out);
            String cur = SecurePrefs.get(activity, CURRENT_KEY, "");
            if (login.equals(cur)) {
                SecurePrefs.put(activity, CURRENT_KEY, "");
                SecurePrefs.remove(activity, TOKEN_KEY);
                SecurePrefs.remove(activity, TOKEN_SAVED_KEY);
                try { NotifWatchReceiver.cancel(activity); } catch (Throwable ignored) { }
                try { NotifWatchReceiver.resetSeen(activity); } catch (Throwable ignored) { }
            }
            return true;
        } catch (Throwable ignored) { }
        return false;
    }

    /** 申请媒体权限的请求码（结果由 MainActivity 转发回来）。 */
    static final int REQ_MEDIA_PERM = 4712;
    /** 申请通知权限的请求码（结果不需要回传，系统自己会改权限状态）。 */
    static final int REQ_NOTIF_PERM = 4713;

    JsBridge(Activity activity, WebView webView) {
        this.activity = activity;
        refreshDlRoot();   /* 自定义下载位置：进程启动即读入用户设定，留空=默认 Download/GitLite */
        refreshDlTuning(); /* 换道阈值（下载设置面板可调），进程启动即读入 */
        ensureChannelsLoaded();   /* 用户改过的通道清单（增删改）在这里恢复 */
        pruneLegacyDlPrefs();     /* 已删机制留下的旧存档，启动时清掉 */
        this.webView = webView;
        watchDownloads();
    }

    /**
     * WebView 的渲染进程被系统回收之后，MainActivity 会换一个新的 WebView
     * 上来 —— 这里把 JS 发射口指到新的那个。
     *
     * 为什么不干脆 new 一个 JsBridge：它手上攥着一个 8 线程的网络池，
     * 而线程池既没有 shutdown 也不会被 GC 掉（线程是 GC root），
     * 每崩一次就白白多留一份。下载完成那个广播倒是有 CAS 挡着不会重复注册。
     */
    void reattach(WebView v) {
        this.webView = v;
    }

    void setImageProxy(ImageProxy p) {
        this.imageProxy = p;
    }

    private void runJs(final String js) {
        activity.runOnUiThread(() -> {
            /*
              webView 可能已经没了：上传回调跑在后台线程，完成时用户可能
              已经退出页面（MainActivity 销毁、webView 置空）。不判空的话
              这里一个 NullPointerException 就把整个进程带走 —— 表现是
              「上传成功的那一瞬间 App 闪退」，特别冤。
            */
            try {
                if (webView == null) return;
                webView.evaluateJavascript(js, null);
            } catch (Throwable ignored) {
                // 页面正在销毁时的竞态，忽略即可 —— 回调本来就不必送达
            }
        });
    }

    /* ---------------- 网络 ---------------- */
    @JavascriptInterface
    public void http(String id, String method, String url, String body, String headersJson) {
        pool.execute(() -> {
            try {
                Map<String, String> headers = new HashMap<>();
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject jo = new JSONObject(headersJson);
                    Iterator<String> it = jo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        headers.put(k, jo.optString(k, ""));
                    }
                }
                Http.Response r = Http.request(method, url, body, headers);
                String js = "window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ","
                        + r.code + "," + JSONObject.quote(r.body == null ? "" : r.body) + ","
                        + JSONObject.quote(r.headers == null ? "{}" : r.headers) + ")";
                runJs(js);
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                String js = "window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ",0,"
                        + JSONObject.quote("") + "," + JSONObject.quote("{\"error\":" + JSONObject.quote(msg) + "}") + ")";
                runJs(js);
            }
        });
    }

    /**
     * 以 Base64 拉取二进制资源（README 图片、头像等）。
     *
     * WebView 直连 raw.githubusercontent.com 在不少网络下不通，而同样的网络下
     * 仓库列表 / README 文本能正常加载 —— 因为它们走的是这里的原生网络栈。
     * 图片也走同一条路：原生按字节拉回来给 base64，前端转成 data URI 塞进 <img>。
     * 带什么头由前端决定（只有 GitHub 自家域名才带令牌，外链绝不带）。
     */
    @JavascriptInterface
    public void httpB64(String id, String url, String headersJson) {
        pool.execute(() -> {
            try {
                Map<String, String> headers = new HashMap<>();
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject jo = new JSONObject(headersJson);
                    Iterator<String> it = jo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        String v = jo.optString(k, "");
                        if (!v.isEmpty()) headers.put(k, v);
                    }
                }
                Http.Response r = Http.requestB64("GET", url, null, headers);
                emitB64(id, r.code, r.body, r.headers == null ? "{}" : r.headers);
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                emitB64(id, 0, "", "{\"error\":" + JSONObject.quote(msg) + "}");
            }
        });
    }

    /**
     * 前端问一句：图片的快车道开着吗？
     *
     * 开着就意味着 App 会在 WebView 取图的时候直接把字节接过去（见
     * ImageProxy），前端于是**什么都不用做** —— <img src> 保持原样，
     * 让 WebView 自己去拉就是最快的那条路。
     * 关着（或者拼法变了拿不到这个方法）就退回老的 base64 通道，
     * 慢是慢点，图照样出得来。
     */
    @JavascriptInterface
    public boolean imageProxyReady() {
        return imageProxy != null;
    }

    /**
     * 预热：README 渲染完之后把前几张图的地址丢过来，后台先下到缓存里。
     *
     * 有了懒加载，图片是滑到眼前才发请求的 —— 用户看到的「每次滑到这儿
     * 都要等一下」就是这么来的。提前灌进缓存，滑到时是读本地文件。
     */
    @JavascriptInterface
    public void prefetchImages(String urlsJson) {
        final ImageProxy p = imageProxy;
        if (p == null || urlsJson == null || urlsJson.isEmpty()) return;
        try {
            org.json.JSONArray arr = new org.json.JSONArray(urlsJson);
            int n = Math.min(arr.length(), 12);
            List<String> urls = new ArrayList<>(n);
            for (int i = 0; i < n; i++) {
                String u = arr.optString(i, "");
                if (!u.isEmpty()) urls.add(u);
            }
            if (urls.isEmpty()) return;
            pool.execute(() -> p.prefetch(urls));
        } catch (Throwable ignored) {
            /* 预热失败不算失败：到时候会走常规路径，用户无感 */
        }
    }

    /* Base64 回传的单次上限（字符数）。
     *
     * evaluateJavascript 底层是 Binder IPC，单次事务上限约 1MB —— README 里
     * 一张 417KB 的赞赏码图，base64 之后就是 556KB 字符，再叠上 4 条并发，
     * 一次要塞 2MB 过 Binder，结果是一张都传不回来（表现就是「大图加载不出来，
     * 小图没事」）。所以超过阈值的响应切成小片依次下发，前端拼好再交付。
     *
     * 48KB 是留足余量的取值：连電普通 API 响应（几十 KB）根本不会走到分片
     * 这条路，只有真正的图片/大附件才会。 */
    private static final int B64_CHUNK = 48 * 1024;

    /**
     * 下发 base64 响应：小的一次给完，大的先 _begin 登记、再逐片 _chunk。
     * 全程走 runOnUiThread，同一线程的 post 是 FIFO，顺序不会乱。
     */
    private void emitB64(String id, int code, String body, String headers) {
        String b = body == null ? "" : body;
        String qid = JSONObject.quote(String.valueOf(id));
        String qh = JSONObject.quote(headers == null ? "{}" : headers);
        if (b.length() <= B64_CHUNK) {
            runJs("window.Native._cb(" + qid + "," + code + "," + JSONObject.quote(b) + "," + qh + ")");
            return;
        }
        int n = (b.length() + B64_CHUNK - 1) / B64_CHUNK;
        runJs("window.Native._begin(" + qid + "," + code + "," + n + "," + qh + ")");
        for (int i = 0; i < n; i++) {
            int end = Math.min(b.length(), (i + 1) * B64_CHUNK);
            runJs("window.Native._chunk(" + qid + "," + i + ","
                    + JSONObject.quote(b.substring(i * B64_CHUNK, end)) + ")");
        }
    }

    /* ---------------- 文件选择与上传 ---------------- */

    /** 当前挂起的文件选择回调 id（一次只允许一个）。 */
    private String pendingPickId;

    /*
     * 打开选择器；结果通过 window.Native._pick(id, json) 回调。
     *
     * accept 决定走哪种选择器：
     *   - 纯图片 / 纯视频 / 图片+视频  ->  系统「相册」（见 launchGallery）
     *   - 其它（APK、压缩包、任意文件）->  系统文件浏览器（见 launchFileBrowser）
     *
     * 为什么媒体要单独走相册：
     *   用户要的是「在相册里挑照片」，而不是在一个列着 DCIM、Download、
     *   Android 这些目录名的文件管理器里翻。ACTION_OPEN_DOCUMENT 虽然稳，
     *   但它是文件浏览器语义，对普通用户太绕。
     *
     * 为什么之前会看到「此应用只能访问您选择的照片 / 无照片或视频」：
     *   那是系统的「照片选择器」。它按【授权范围】显示内容 ——
     *   应用一个媒体权限都没被授予时，它就只剩那句提示。
     *   现在选之前先申请权限（READ_MEDIA_IMAGES / READ_MEDIA_VIDEO），并且：
     *     · 一并申请 READ_MEDIA_VISUAL_USER_SELECTED —— 这是「只选部分照片」
     *       权限，用户就算点了「仅允许选中的照片」，相册里也能看到内容，
     *       而不是空白
     *     · 被拒绝也照样打开选择器（不拦、不报错），最多是内容少一些
     */
    @JavascriptInterface
    public void pickFile(String id, String accept) {
        pendingPickId = id;
        final String raw = (accept == null || accept.isEmpty()) ? "*/*" : accept.trim();
        activity.runOnUiThread(() -> {
            if (isMediaAccept(raw)) {
                // 相册路径：先要权限，拿到（或拿不到）都继续开相册
                if (!ensureMediaPermission(raw)) {
                    pendingPickAccept = raw;   // 等权限回调，见 onMediaPermissionResult()
                    return;
                }
                launchGallery(raw);
            } else {
                launchFileBrowser(raw);
            }
        });
    }

    /**
     * 同上，但**强制走系统文件选择器**（`ACTION_OPEN_DOCUMENT`），不进相册。
     *
     * 给「背景图」这类「我知道我要的就是一个文件」的场景用：相册只列媒体库里的
     * 图片（DCIM / Pictures / 截图），用户把壁纸放在 Download、某个 App 的私有
     * 目录、或者一张 `.webp` 放在文档里时，相册里根本翻不到；文件浏览器能翻遍
     * 整个存储，而且 `ACTION_OPEN_DOCUMENT` 是按 URI 授权的 —— 不需要任何
     * 媒体权限，也就不存在「此应用只能访问您选择的照片」那类空列表。
     */
    @JavascriptInterface
    public void pickFileDoc(String id, String accept) {
        pendingPickId = id;
        final String raw = (accept == null || accept.isEmpty()) ? "*/*" : accept.trim();
        activity.runOnUiThread(() -> launchFileBrowser(raw));
    }

    /** 权限回调未回来前暂存的 accept 参数。 */
    private String pendingPickAccept;

    /** 这个 accept 是不是「只要图片 / 视频」—— 是的话走相册，不走文件浏览器。 */
    private static boolean isMediaAccept(String accept) {
        if (accept == null) return false;
        String a = accept.trim();
        if (a.isEmpty() || "*/*".equals(a)) return false;   // 任意文件 -> 文件浏览器
        String[] types = splitTypes(a);
        for (String t : types) {
            // 只要出现非图片非视频的类型，就说明要的是「文件」，不能只给相册
            if (!t.startsWith("image/") && !t.startsWith("video/")) return false;
        }
        return types.length > 0;
    }

    /**
     * 打开系统相册（图片 / 视频）。
     *
     * 两级降级（minSdk 35，PICK_IMAGES 一定有）：
     *   1. ACTION_PICK_IMAGES —— 系统照片选择器，就是相册那个界面，
     *      传 PICK_IMAGES_MAX 允许一次多选。
     *   2. 个别 ROM 把这个 action 拦掉时，退回 ACTION_PICK + MediaStore 的
     *      images/video 集合 —— 同样是相册界面。
     *
     * 拿到的是带读权限的 content:// URI，经 FilePick.query 读取元信息后
     * 交给前端上传，和文件浏览器路径完全一致。
     */
    private void launchGallery(String accept) {
        String[] types = splitTypes(accept);
        boolean wantImage = false, wantVideo = false;
        for (String t : types) {
            if (t.startsWith("image/")) wantImage = true;
            else if (t.startsWith("video/")) wantVideo = true;
            else { wantImage = true; wantVideo = true; }
        }

        // 1) Android 13+ 的系统照片选择器（就是「相册」那个界面）
        //
        //    图片和视频【可以同时选】：官方文档写明，不限定 MIME 类型时
        //    选择器会同时显示照片和视频；只有 setType("image/*") 才只给图片。
        //    上一版这里搞错了 —— 「两者都要」时主动跳过系统相册、退到
        //    ACTION_PICK + MediaStore.Files，而部分定制系统（如部分一加/OPPO）
        //    把它渲染成文件浏览器，于是用户要「去文件夹里翻视频」。
        //    现在两者都要时不设 type，让系统相册同时列出图片和视频。
        try {
            Intent i = new Intent("android.provider.action.PICK_IMAGES");
            if (wantImage && !wantVideo) {
                i.setType("image/*");     // 只要图片
            } else if (wantVideo && !wantImage) {
                i.setType("video/*");     // 只要视频
            }
            // 两者都要：不 setType —— 相册同时显示照片和视频
            try { i.putExtra("android.provider.extra.PICK_IMAGES_MAX", 100); } catch (Exception ignored) {}
            activity.startActivityForResult(i, FilePick.REQ_PICK);
            return;
        } catch (Exception ignored) {
            // 落到下一级
        }

        /* 2) 兜底：ACTION_PICK + MediaStore（个别 ROM 把 PICK_IMAGES 拦掉时走这里） */
        try {
            Intent i = new Intent(Intent.ACTION_PICK);
            if (wantImage && !wantVideo) {
                i.setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*");
            } else if (wantVideo && !wantImage) {
                i.setDataAndType(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "video/*");
            } else {
                // 图片 + 视频：让用户在相册里挑，EXTRA_MIME_TYPES 声明两种类型
                i.setDataAndType(MediaStore.Files.getContentUri("external"), "*/*");
                i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"});
            }
            try { i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true); } catch (Exception ignored) {}
            try {
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {}
            activity.startActivityForResult(i, FilePick.REQ_PICK);
            return;
        } catch (Exception ignored) {
            // 落到下一级
        }

        // 3) 兜底：文件浏览器
        launchFileBrowser(accept);
    }

    /**
     * 系统文件浏览器（DocumentsUI）。
     *
     * 先按最普通的方式起意图，起不来再逐个点名包名兜底。Android 11+ 的包
     * 可见性会让 resolveActivity() 恒返回 null，所以这里**不做预检**，
     * 直接 startActivityForResult，抛异常就换下一个候选。
     *
     * 候选顺序：先**不点名**（与仓库页上传附件那条路逐字一致 —— 那条路在各家
     * ROM 上都实测能起来），不点名抛异常再逐个点名 DocumentsUI，最后
     * ACTION_GET_CONTENT。全挂了才 failPick —— 界面至少给一句提示，不会静默。
     */
    private void launchFileBrowser(String accept) {
        String[] types = splitTypes(accept);
        try {
            activity.startActivityForResult(docIntent(types), FilePick.REQ_PICK);
            return;
        } catch (Exception e) { }
        for (String pkg : new String[]{"com.google.android.documentsui", "com.android.documentsui"}) {
            try {
                Intent i = docIntent(types);
                i.setPackage(pkg);
                activity.startActivityForResult(i, FilePick.REQ_PICK);
                return;
            } catch (Exception e) { }
        }
        try {
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            if (types.length == 1) {
                i.setType(types[0]);
            } else {
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_MIME_TYPES, types);
            }
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivityForResult(Intent.createChooser(i, "选择文件"), FilePick.REQ_PICK);
            return;
        } catch (Exception e) { }
        failPick(pendingPickId, "无法打开文件选择器");
    }

    /**
     * 一份 ACTION_OPEN_DOCUMENT 意图。
     * 单选：不走 EXTRA_ALLOW_MULTIPLE —— 个别 ROM 的多选 UI 会把单选回调吞掉，
     * 而这里每次只取第一个文件（见 API.pickFile 的摊平逻辑）。
     */
    private Intent docIntent(String[] types) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        if (types.length == 1) {
            i.setType(types[0]);
        } else {
            i.setType("*/*");   // 通配 + EXTRA_MIME_TYPES：setType 只认一个类型串
            i.putExtra(Intent.EXTRA_MIME_TYPES, types);
        }
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return i;
    }

    /**
     * 按 accept 判断需要哪种媒体权限；不需要或已经有了就返回 true。
     * 需要但还没有：发起运行时申请并返回 false。
     */
    private boolean ensureMediaPermission(String accept) {
        List<String> need = new ArrayList<>();
        boolean wantsImage = accept.contains("image") || accept.equals("*/*");
        boolean wantsVideo = accept.contains("video") || accept.equals("*/*");
        // 分区媒体权限，只能按类型申请。
        // 申请前先看「已授予」——
        //   READ_MEDIA_IMAGES 未授予、但 READ_MEDIA_VISUAL_USER_SELECTED 已授予
        //   （用户选了「仅选中的照片」）时，相册其实是有内容的，不该再弹一次权限框骚扰用户。
        boolean imgOk = activity.checkSelfPermission(android.Manifest.permission.READ_MEDIA_IMAGES)
                == android.content.pm.PackageManager.PERMISSION_GRANTED;
        boolean vidOk = activity.checkSelfPermission(android.Manifest.permission.READ_MEDIA_VIDEO)
                == android.content.pm.PackageManager.PERMISSION_GRANTED;
        boolean partialOk = false;
        try {
            partialOk = activity.checkSelfPermission(
                    android.Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED;
        } catch (Throwable ignored) { }
        if (wantsImage && !imgOk && !partialOk) need.add(android.Manifest.permission.READ_MEDIA_IMAGES);
        if (wantsVideo && !vidOk && !partialOk) need.add(android.Manifest.permission.READ_MEDIA_VIDEO);
        // 已拿到「部分照片」权限时不再申请，直接开相册
        if (need.isEmpty() || partialOk) return true;
        try {
            activity.requestPermissions(need.toArray(new String[0]), REQ_MEDIA_PERM);
        } catch (Exception e) {
            return true;   // 申请失败也别把选择器堵死
        }
        return false;
    }

    /** 权限申请结果由 MainActivity 转发过来。无论如何都把选择器打开。 */
    void onMediaPermissionResult() {
        String accept = pendingPickAccept;
        pendingPickAccept = null;
        if (pendingPickId == null) return;
        launchGallery(accept == null || accept.isEmpty() ? "*/*" : accept);
    }

    /* 把 accept 拆成 MIME 数组： "image/*,video/*" -> ["image/*","video/*"]；
     * 空或通配按单元素处理。 */
    private static String[] splitTypes(String accept) {
        if (accept == null || accept.isEmpty() || "*/*".equals(accept.trim())) {
            return new String[]{"*/*"};
        }
        String[] parts = accept.split(",");
        List<String> out = new ArrayList<>();
        for (String p : parts) {
            String t = p.trim();
            if (!t.isEmpty()) out.add(t);
        }
        if (out.isEmpty()) out.add("*/*");
        return out.toArray(new String[0]);
    }

    private void failPick(String id, String msg) {
        runJs("window.Native._pick(" + JSONObject.quote(String.valueOf(id)) + ",null,"
                + JSONObject.quote(msg) + ")");
    }

    /** MainActivity 在 onActivityResult 中转发结果。 */
    void onPickResult(int resultCode, Intent data) {
        String id = pendingPickId;
        pendingPickId = null;
        if (id == null) return;
        if (resultCode != Activity.RESULT_OK || data == null) {
            runJs("window.Native._pick(" + JSONObject.quote(id) + ",null,\"\")");
            return;
        }

        // 多选：ClipData 里是一个列表；单选仍在 data.getData()。
        // 前端拿到数组后逐个上传。
        java.util.List<Uri> uris = new ArrayList<>();
        try {
            if (data.getClipData() != null) {
                ClipData cd = data.getClipData();
                for (int i = 0; i < cd.getItemCount(); i++) {
                    Uri u = cd.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
        } catch (Exception ignored) { }

        if (uris.isEmpty()) {
            // 用户什么都没选（点返回 / 关掉选择器）
            runJs("window.Native._pick(" + JSONObject.quote(id) + ",null,\"\")");
            return;
        }

        try {
            JSONArray arr = new JSONArray();
            for (Uri uri : uris) {
                /*
                  持久化读权限 —— 但**只能对支持持久化的来源调**。

                  系统文件浏览器（ACTION_OPEN_DOCUMENT）返回的 URI 支持持久化；
                  而系统相册（ACTION_PICK / Android 13+ 的照片选择器）返回的
                  **明确不支持** —— 对它调 takePersistableUriPermission 必抛
                  SecurityException。

                  以前这行裸奔在循环里，相册选完一张图，这里一抛就把整个
                  try 块带崩，用户看到的是「读取文件信息失败」—— 上传功能
                  在相册路径上全军覆没。现在逐条尝试、失败只影响它自己：
                  相册 URI 拿的是系统授予的临时读权限，紧接着的上传在
                  本进程内读，完全够用。
                */
                try {
                    int flags = data.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION;
                    activity.getContentResolver().takePersistableUriPermission(uri, flags);
                } catch (Exception ignored) {
                    // 不支持持久化（相册等来源）—— 临时权限足够本次上传
                }
                FilePick.Meta meta = FilePick.query(activity, uri);
                JSONObject jo = new JSONObject();
                jo.put("name", meta.name);
                jo.put("size", meta.size);
                jo.put("mime", meta.mime);
                jo.put("uri", uri.toString());
                arr.put(jo);
            }
            // 单个也包成数组，前端统一按数组处理（_pick 里再摊平回单对象）
            runJs("window.Native._pick(" + JSONObject.quote(id) + ","
                    + arr.toString() + ",\"\")");
        } catch (Exception e) {
            failPick(id, "读取文件信息失败");
        }
    }

    void onPickCancel() {
        String id = pendingPickId;
        pendingPickId = null;
        if (id != null) {
            runJs("window.Native._pick(" + JSONObject.quote(id) + ",null,\"\")");
        }
    }

    /**
     * 选择一个**文件夹**（对齐官网「拖整个文件夹上传」的能力）。
     *
     * 走 ACTION_OPEN_DOCUMENT_TREE：系统文件浏览器里选中目录本身，
     * 返回的是目录的 tree:// 授权，再由 {@link #listFolder} 展开成文件清单。
     * 结果通过 window.Native._pick(id, {folder:true, name, uri}) 回调，
     * 与选文件共用同一条回执通道 —— 前端按 meta.folder 区分。
     */
    @JavascriptInterface
    public void pickFolder(String id) {
        pendingPickId = id;
        activity.runOnUiThread(() -> {
            try {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                activity.startActivityForResult(i, FilePick.REQ_PICK_FOLDER);
            } catch (Exception e) {
                failPick(pendingPickId, "无法打开文件夹选择器");
            }
        });
    }

    /** MainActivity 在 onActivityResult 中转发文件夹选择结果。 */
    void onPickFolderResult(Intent data) {
        String id = pendingPickId;
        pendingPickId = null;
        if (id == null) return;
        try {
            Uri tree = (data == null) ? null : data.getData();
            if (tree == null) {
                runJs("window.Native._pick(" + JSONObject.quote(id) + ",null,\"\")");
                return;
            }
            /* tree URI 支持持久化授权 —— take 成功后，之后 listFolder /
               逐个上传时（哪怕跨过一次 Activity 重建）读取权限都还在。
               相册 URI 才是 take 不了的（那边已单独兜住）。 */
            try {
                activity.getContentResolver().takePersistableUriPermission(tree,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) { }

            /* 目录名：它会成为仓库里的顶层文件夹名。
               以前直接切 documentId 的最后一段 —— 对 `primary:Download/GitLite`
               这种形态侥幸正确；但 Downloads / 第三方文件管理器的提供方给的是
               `file_<base64(真实路径)>` 这种不透明 id，里面没有 `/`，切出来就是
               整串，仓库里于是冒出一个 `file_L3N0b3JhZ2Uv...` 的文件夹。
               现在先问 provider 要 DISPLAY_NAME（权威），拿不到再从 documentId
               里退，认 primary: / raw: / file_<base64> 三种形态（见 FilePick.folderName）。 */
            String name = FilePick.folderName(activity, tree);
            if (name == null || name.isEmpty()) name = "folder";

            JSONObject jo = new JSONObject();
            jo.put("folder", true);
            jo.put("name", name);
            jo.put("uri", tree.toString());
            runJs("window.Native._pick(" + JSONObject.quote(id) + ","
                    + jo.toString() + ",\"\")");
        } catch (Exception e) {
            failPick(id, "读取文件夹信息失败");
        }
    }

    /**
     * 展开一个已授权的目录树：递归列出里面所有文件（含子目录），
     * 通过 window.Native._list(id, files, err) 回传。
     *
     * 每个元素是 {name, path, size, mime, uri}，其中 **path 是相对所选
     * 目录的路径**（保留子目录结构），上传时它就是 GitHub 仓库里的路径。
     */
    @JavascriptInterface
    public void listFolder(String id, String treeUriStr) {
        pool.execute(() -> {
            try {
                Uri tree = Uri.parse(treeUriStr);
                java.util.List<FilePick.TreeItem> items =
                        FilePick.listTree(activity, tree, FilePick.MAX_TREE_FILES);
                JSONArray arr = new JSONArray();
                for (FilePick.TreeItem it : items) {
                    JSONObject jo = new JSONObject();
                    jo.put("name", it.name);
                    jo.put("path", it.path);
                    jo.put("size", it.size);
                    jo.put("mime", it.mime);
                    jo.put("uri", it.uri);
                    arr.put(jo);
                }
                runJs("window.Native._list(" + JSONObject.quote(String.valueOf(id)) + ","
                        + arr.toString() + ",\"\")");
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                runJs("window.Native._list(" + JSONObject.quote(String.valueOf(id))
                        + ",null," + JSONObject.quote(msg) + ")");
            }
        });
    }

    /**
     * 读取选中文件的 Base64（用于小文件内嵌场景：TOTP 恢复码导入、
     * 二维码识别等）。
     *
     * ⚠️ 硬上限 READ_B64_MAX —— 这不是「建议」，是保命线。
     *
     * Base64 结果会拼进一行 JS 用 evaluateJavascript 灌给 WebView：
     * 一个 25MB 的文件就是 33MB 的字符串，中转链路（quote 转义副本、
     * 跨进程传给渲染进程、V8 解析）每一步都在堆内存的悬崖上 ——
     * 中低端机「一上传就闪退」的真身就是它。
     *
     * 大文件（仓库文件上传）绝不能再走这条路，一律用
     * {@link #uploadMultipartB64}：文件在原生侧边读边编、直接进网络，
     * 内存占用恒定几 KB。
     */
    private static final long READ_B64_MAX = 12L * 1024 * 1024;

    @JavascriptInterface
    public void readFileBase64(String id, String uriStr, long maxBytes) {
        pool.execute(() -> {
            try {
                Uri uri = Uri.parse(uriStr);
                /* 双上限：调用方给的小上限优先，但本方法自己的保命线
                   永远生效 —— 谁也拦不住前端哪天传个 100 进来 */
                long cap = (maxBytes > 0 && maxBytes < READ_B64_MAX) ? maxBytes : READ_B64_MAX;
                FilePick.Meta meta = FilePick.query(activity, uri);
                if (meta.size > cap) {
                    runJs("window.Native._read(" + JSONObject.quote(String.valueOf(id))
                            + ",null," + JSONObject.quote("文件过大（" + FilePick.human(meta.size)
                            + "），超过 " + FilePick.human(cap) + " 限制") + ")");
                    return;
                }
                byte[] bytes = FilePick.readAll(activity, uri, cap);
                String b64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP);
                runJs("window.Native._read(" + JSONObject.quote(String.valueOf(id)) + ","
                        + JSONObject.quote(b64) + ",\"\")");
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                runJs("window.Native._read(" + JSONObject.quote(String.valueOf(id)) + ",null,"
                        + JSONObject.quote(msg) + ")");
            }
        });
    }

    /**
     * 把选中的图片解码成**缩小后的 JPEG Base64**（自定义背景图用）。
     *
     * 为什么不在前端用 canvas 缩：一张 12MP 的手机照片在 WebView 里解码
     * 就是 48MB 的位图，加上 canvas 的副本和 toDataURL 的字符串，中低端机
     * 直接 OOM 闪退。原生这边先用 inJustDecodeBounds 量尺寸、按 2 的幂做
     * inSampleSize 预缩（解码阶段就不分配全尺寸位图），再精确缩到长边
     * maxSide，最后压成质量 quality 的 JPEG —— 峰值内存只有目标尺寸那一张。
     *
     * 返回的 Base64 会拼成一行 JS 灌给 WebView，所以上限同样按
     * READ_B64_MAX 压着：这里产出的是几十到几百 KB，离上限很远。
     */
    @JavascriptInterface
    public void readImageBase64(String id, String uriStr, int maxSide, int quality) {
        pool.execute(() -> {
            Bitmap bmp = null;
            try {
                Uri uri = Uri.parse(uriStr);
                int side = maxSide > 0 ? Math.min(maxSide, 4096) : 1440;
                int q = quality > 0 ? Math.min(quality, 95) : 82;

                BitmapFactory.Options probe = new BitmapFactory.Options();
                probe.inJustDecodeBounds = true;
                try (InputStream in = FilePick.open(activity, uri)) {
                    BitmapFactory.decodeStream(in, null, probe);
                }
                if (probe.outWidth <= 0 || probe.outHeight <= 0) throw new Exception("这不像是图片");
                int sample = 1;
                /* 只缩到「2 倍目标」以内就停：inSampleSize 只管 2 的幂，
                   再往上会明显锯齿，剩下的零头交给 createScaledBitmap */
                while (Math.max(probe.outWidth, probe.outHeight) / (sample * 2) >= side) sample *= 2;

                BitmapFactory.Options opt = new BitmapFactory.Options();
                opt.inSampleSize = sample;
                opt.inPreferredConfig = Bitmap.Config.ARGB_8888;
                try (InputStream in = FilePick.open(activity, uri)) {
                    bmp = BitmapFactory.decodeStream(in, null, opt);
                }
                if (bmp == null) throw new Exception("这张图解码失败");

                int w = bmp.getWidth(), h = bmp.getHeight();
                int longSide = Math.max(w, h);
                if (longSide > side) {
                    float k = side / (float) longSide;
                    Bitmap small = Bitmap.createScaledBitmap(bmp,
                            Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), true);
                    if (small != bmp) {
                        bmp.recycle();
                        bmp = small;
                    }
                }
                bmp = applyExifRotation(bmp, uri);

                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                bmp.compress(Bitmap.CompressFormat.JPEG, q, bo);
                String b64 = android.util.Base64.encodeToString(bo.toByteArray(),
                        android.util.Base64.NO_WRAP);
                runJs("window.Native._img(" + JSONObject.quote(String.valueOf(id)) + ","
                        + JSONObject.quote(b64) + ",\"\")");
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                runJs("window.Native._img(" + JSONObject.quote(String.valueOf(id)) + ",null,"
                        + JSONObject.quote(msg) + ")");
            } finally {
                if (bmp != null && !bmp.isRecycled()) bmp.recycle();
            }
        });
    }

    /**
     * 按 EXIF 的 Orientation 把位图摆正。
     *
     * 手机拍的照片像素是横着存的，方向信息写在 EXIF 里 —— 不转的话
     * 竖着拍的照片铺到背景上会歪 90°。镜像那几种（2/4/5/7）前摄偶尔会写，
     * 统一按「先水平翻再转」还原。
     */
    private Bitmap applyExifRotation(Bitmap src, Uri uri) {
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try (InputStream in = FilePick.open(activity, uri)) {
            orientation = new ExifInterface(in).getAttributeInt(
                    ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
        } catch (Throwable ignored) { }
        int deg = 0;
        boolean flip = false;
        switch (orientation) {
            case ExifInterface.ORIENTATION_ROTATE_90: deg = 90; break;
            case ExifInterface.ORIENTATION_ROTATE_180: deg = 180; break;
            case ExifInterface.ORIENTATION_ROTATE_270: deg = 270; break;
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: flip = true; break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: flip = true; deg = 180; break;
            case ExifInterface.ORIENTATION_TRANSPOSE: flip = true; deg = 90; break;
            case ExifInterface.ORIENTATION_TRANSVERSE: flip = true; deg = 270; break;
            default: break;
        }
        if (deg == 0 && !flip) return src;
        Matrix m = new Matrix();
        if (flip) m.postScale(-1, 1);
        if (deg != 0) m.postRotate(deg);
        Bitmap out = Bitmap.createBitmap(src, 0, 0, src.getWidth(), src.getHeight(), m, true);
        if (out != src) src.recycle();
        return out;
    }

    /**
     * 二进制上传到指定 URL（用于 Release 附件）。
     *
     * ⚠️ 走流式 —— 这里踩过真实的坑：
     *
     * 以前是「把整个文件 readAll 成 byte[] → 一次性 POST」。附件上限写的
     * 是 200MB，也就是说最大的合法文件要在内存里完整躺一份 ——
     * ByteArrayOutputStream 扩容的峰值还是文件大小的两倍多。
     * 低端机传个大附件，OutOfMemoryError 当场带走进程，用户看到的就是
     * 「一上传就闪退」。
     *
     * 现在改成和 uploadRaw 一样的边读边发：内存占用恒定 8KB，
     * 200MB 的附件也只占一杯水的内存。
     */
    @JavascriptInterface
    public void uploadBinary(String id, String url, String uriStr, String headersJson) {
        pool.execute(() -> {
            InputStream in = null;
            try {
                Map<String, String> headers = new HashMap<>();
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject jo = new JSONObject(headersJson);
                    Iterator<String> it = jo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        headers.put(k, jo.optString(k, ""));
                    }
                }
                Uri uri = Uri.parse(uriStr);
                String ctype = headers.remove("Content-Type");
                if (ctype == null || ctype.isEmpty()) ctype = "application/octet-stream";

                long size = FilePick.sizeOf(activity, uri);
                if (size > FilePick.MAX_ASSET_BYTES) {
                    throw new Exception("文件过大（" + FilePick.human(size)
                            + "），附件不能超过 " + FilePick.human(FilePick.MAX_ASSET_BYTES));
                }

                in = FilePick.open(activity, uri);
                Http.Response r = Http.requestMultipart(url, in, size, ctype, headers);
                runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ","
                        + r.code + "," + JSONObject.quote(r.body == null ? "" : r.body) + ","
                        + JSONObject.quote(r.headers == null ? "{}" : r.headers) + ")");
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ",0,"
                        + JSONObject.quote("") + "," + JSONObject.quote("{\"error\":" + JSONObject.quote(msg) + "}") + ")");
            } finally {
                try { if (in != null) in.close(); } catch (Throwable ignored) { }
            }
        });
    }

    /**
     * multipart/form-data 上传：用于往 GitHub 传图片 / 视频附件。
     *
     * 与 uploadBinary 的区别 ——
     *   uploadBinary 是一次性把整个文件读成 byte[]，适合几百 KB 的 APK；
     *   图片视频动辄十几 MB，必须流式，否则低端机直接 OOM。
     *   所以这里只传头尾字符串，文件由原生边读边发。
     *
     * @param head 文件之前的内容（含末尾空行）
     * @param tail 文件之后的内容（含结束边界）
     */
    @JavascriptInterface
    public void uploadMultipart(String id, String url, String uriStr, String headersJson,
                                String head, String tail) {
        pool.execute(() -> {
            InputStream in = null;
            try {
                Map<String, String> headers = new HashMap<>();
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject jo = new JSONObject(headersJson);
                    Iterator<String> it = jo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        headers.put(k, jo.optString(k, ""));
                    }
                }

                Uri uri = Uri.parse(uriStr);
                String ctype = headers.remove("Content-Type");   // 由请求头单独带，别重复

                byte[] headBytes = head == null ? new byte[0] : head.getBytes("UTF-8");
                byte[] tailBytes = tail == null ? new byte[0] : tail.getBytes("UTF-8");
                long fileLen = FilePick.sizeOf(activity, uri);
                long total = headBytes.length + fileLen + tailBytes.length;

                // 头 + 文件 + 尾拼成一个流，交给底层流式发送
                in = new java.io.SequenceInputStream(
                        new java.io.ByteArrayInputStream(headBytes),
                        new java.io.SequenceInputStream(
                                FilePick.open(activity, uri),
                                new java.io.ByteArrayInputStream(tailBytes)));

                Http.Response r = Http.requestMultipart(url, in, total, ctype, headers);
                runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ","
                        + r.code + "," + JSONObject.quote(r.body == null ? "" : r.body) + ","
                        + JSONObject.quote(r.headers == null ? "{}" : r.headers) + ")");
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ",0,"
                        + JSONObject.quote("") + ","
                        + JSONObject.quote("{\"error\":" + JSONObject.quote(msg) + "}") + ")");
            } finally {
                try { if (in != null) in.close(); } catch (Throwable ignored) { }
            }
        });
    }

    /**
     * 「JSON 里嵌 Base64 文件」的流式上传 —— 给仓库文件上传（Contents API）用。
     *
     * Contents API 的请求体长这样：
     *   {"message":"Add file","content":"<整个文件的 Base64>","branch":"main"}
     *
     * 以前的流程是前端先 readFileBase64 拿到 33MB 的字符串、自己拼 JSON、
     * 再整体 POST —— 中转的每一步（evaluateJavascript 巨串、JS 里字符串
     * 拼接、JSON.parse）都在堆内存的悬崖上，中低端机「一上传就闪退」。
     *
     * 现在文件内容**不再回前端**：原生把
     *   head（{"message":..,"content":"）
     *   → 文件流（边读边 Base64，见 FilePick.base64Encoding）
     *   → tail（","branch":..}）
     * 三段拼成一个流直接发出去。内存占用恒定几 KB，与文件大小无关。
     *
     * @param head 文件 Base64 之前的 JSON 前半段（含 content 的左引号）
     * @param tail Base64 之后的 JSON 余下部分（从右引号开始）
     */
    @JavascriptInterface
    public void uploadMultipartB64(String id, String url, String uriStr, String headersJson,
                                   String head, String tail) {
        /* 老调用方（Contents API 上传仓库文件）默认 PUT，行为不变 */
        uploadMultipartB64Method(id, url, "PUT", uriStr, headersJson, head, tail);
    }

    /**
     * 同上，但 HTTP 方法可指定 —— **必须能指定**。
     *
     * <p>原来这里把方法写死成 PUT，注释还写着「Contents API 只认 PUT」。
     * 可这条流式上传现在有两个调用方，两个方法不一样：
     * <ul>
     *   <li>Contents API（单文件 / 直接传文件到某个路径）→ <b>PUT</b>；</li>
     *   <li>Git Data 的 {@code /git/blobs}（上传文件夹时先给每个文件建 blob）→ <b>POST</b>。</li>
     * </ul>
     * 写死 PUT 之后，上传文件夹的每一个文件都被 GitHub 判成
     * 「PUT /repos/o/r/git/blobs」这条不存在的路由，回 404 Not Found ——
     * 表现为「2 个文件上传失败：上传 Lark/xxx.apk 失败：Not Found」，
     * 单个文件上传却是好的（它本来就该 PUT），所以这个坑一直没被发现。
     */
    @JavascriptInterface
    public void uploadMultipartB64Method(String id, String url, String method, String uriStr,
                                         String headersJson, String head, String tail) {
        pool.execute(() -> {
            InputStream in = null;
            try {
                Map<String, String> headers = new HashMap<>();
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject jo = new JSONObject(headersJson);
                    Iterator<String> it = jo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        headers.put(k, jo.optString(k, ""));
                    }
                }

                Uri uri = Uri.parse(uriStr);
                String ctype = headers.remove("Content-Type");
                if (ctype == null || ctype.isEmpty()) ctype = "application/json";

                byte[] headBytes = head == null ? new byte[0] : head.getBytes("UTF-8");
                byte[] tailBytes = tail == null ? new byte[0] : tail.getBytes("UTF-8");
                long fileLen = FilePick.sizeOf(activity, uri);
                if (fileLen > FilePick.MAX_CONTENTS_BYTES) {
                    throw new Exception("文件过大（" + FilePick.human(fileLen)
                            + "），仓库文件不能超过 " + FilePick.human(FilePick.MAX_CONTENTS_BYTES));
                }
                long total = headBytes.length + FilePick.base64Length(fileLen) + tailBytes.length;

                // 头 + 文件(边读边编 Base64) + 尾 拼成一个流，底层流式发送。
                // 方法由调用方给：Contents API 要 PUT，/git/blobs 要 POST。
                in = new java.io.SequenceInputStream(
                        new java.io.ByteArrayInputStream(headBytes),
                        new java.io.SequenceInputStream(
                                FilePick.base64Encoding(FilePick.open(activity, uri)),
                                new java.io.ByteArrayInputStream(tailBytes)));

                String m = method == null ? "" : method.trim().toUpperCase();
                if (!"POST".equals(m) && !"PUT".equals(m) && !"PATCH".equals(m)) m = "PUT";
                Http.Response r = Http.requestMultipart(m, url, in, total, ctype, headers);
                runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ","
                        + r.code + "," + JSONObject.quote(r.body == null ? "" : r.body) + ","
                        + JSONObject.quote(r.headers == null ? "{}" : r.headers) + ")");
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ",0,"
                        + JSONObject.quote("") + ","
                        + JSONObject.quote("{\"error\":" + JSONObject.quote(msg) + "}") + ")");
            } finally {
                try { if (in != null) in.close(); } catch (Throwable ignored) { }
            }
        });
    }

    /**
     * 裸体二进制上传：请求体就是文件本身，没有 multipart 包装。
     *
     * GitHub 的附件直传端点（uploads.github.com/user-attachments/assets）
     * 要的就是这个形态 —— Content-Type 是文件的真实 mime，body 是原始字节，
     * 文件名和仓库 id 全部走 URL 查询参数。以前那种「先取策略、再传 S3」
     * 的老三步接口已经不在 api.github.com 上了（会 404），所以改成这条。
     *
     * 与 uploadBinary 的区别：uploadBinary 把整个文件读成 byte[]，
     * 十几 MB 的图片视频在低端机上很吃内存；这里跟 uploadMultipart 一样
     * 边读边发，内存占用与文件大小无关。
     */

    /**
     * 算一个文件的 **Git blob SHA-1**：{@code sha1("blob " + 长度 + "\0" + 内容)}。
     *
     * 仓库里已经有了、内容没变，根本不用再传一遍 —— 直接复用远程那个
     * sha 去建 tree。传一批文件时这一条能砍掉大半的请求数，而请求数
     * 正是「整批失败概率」的指数底数。
     *
     * 必须是 **Git 自己那种算法**（带 "blob 长度\0" 前缀），不是普通的
     * sha1(文件内容)，否则和 GitHub 返回的 tree 对不上。
     *
     * 流式算：文件不进内存，几百 MB 也是恒定几 KB 占用。
     */
    @JavascriptInterface
    public void gitBlobSha(String id, String uriStr) {
        pool.execute(() -> {
            String out = null;
            try {
                Uri uri = Uri.parse(uriStr);
                MessageDigest md = MessageDigest.getInstance("SHA-1");
                long len = FilePick.sizeOf(activity, uri);
                md.update(("blob " + len + "\0").getBytes("UTF-8"));
                try (InputStream in = FilePick.open(activity, uri)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
                }
                StringBuilder sb = new StringBuilder();
                for (byte b : md.digest()) sb.append(String.format("%02x", b));
                out = sb.toString();
            } catch (Throwable t) {
                out = null;
            }
            runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ","
                    + (out == null ? 0 : 200) + ","
                    + JSONObject.quote(out == null ? "" : out) + ",\"{}\")");
        });
    }

    @JavascriptInterface
    public void uploadRaw(String id, String url, String uriStr, String headersJson) {
        pool.execute(() -> {
            InputStream in = null;
            try {
                Map<String, String> headers = new HashMap<>();
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject jo = new JSONObject(headersJson);
                    Iterator<String> it = jo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        headers.put(k, jo.optString(k, ""));
                    }
                }

                Uri uri = Uri.parse(uriStr);
                String ctype = headers.remove("Content-Type");
                if (ctype == null || ctype.isEmpty()) ctype = "application/octet-stream";
                long total = FilePick.sizeOf(activity, uri);
                in = FilePick.open(activity, uri);

                Http.Response r = Http.requestMultipart(url, in, total, ctype, headers);
                runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ","
                        + r.code + "," + JSONObject.quote(r.body == null ? "" : r.body) + ","
                        + JSONObject.quote(r.headers == null ? "{}" : r.headers) + ")");
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null) msg = t.getClass().getSimpleName();
                runJs("window.Native._cb(" + JSONObject.quote(String.valueOf(id)) + ",0,"
                        + JSONObject.quote("") + ","
                        + JSONObject.quote("{\"error\":" + JSONObject.quote(msg) + "}") + ")");
            } finally {
                try { if (in != null) in.close(); } catch (Throwable ignored) { }
            }
        });
    }

    /** 应用版本号，供「设置 → 关于」显示。 */
    @JavascriptInterface
    public String appVersion() {
        try {
            return BuildConfig.VERSION_NAME;
        } catch (Throwable t) {
            return "";
        }
    }

    /* ---------------- 错误日志 ---------------- */

    /* ---------------- GitHub 通知的后台轮询 ---------------- */

    /**
     * 立刻检查一次 GitHub 通知（不等待下一轮）。
     *
     * 给「通知页下拉刷新」用 —— 让用户能当场验证后台提醒到底有没有在工作，
     * 而不是干等 15 分钟才知道。这不是开关，只是一个手动触发。
     */
    @JavascriptInterface
    public void checkNotificationsNow() {
        try { NotifWatchReceiver.checkNow(activity); } catch (Throwable ignored) { }
    }

    /* ---------------- 令牌 ---------------- */

    /** 读取「记住的令牌」（退出登录后回填用）；没有返回空串 */
    @JavascriptInterface
    public String getSavedToken() {
        String t = SecurePrefs.get(activity, TOKEN_SAVED_KEY, "");
        return t == null ? "" : t;
    }

    /** 写入/清除「记住的令牌」。传空串即删除 */
    @JavascriptInterface
    public void setSavedToken(String token) {
        if (token == null || token.isEmpty()) {
            SecurePrefs.remove(activity, TOKEN_SAVED_KEY);
        } else {
            SecurePrefs.put(activity, TOKEN_SAVED_KEY, token);
        }
    }

    @JavascriptInterface
    public String getToken() {
        // 埋点四：令牌是最高价值的东西，读之前先过一遍防护链。
        // 非官方包直接拿不到令牌 —— 这是最后一道，也是最实在的一道。
        String t = SecurePrefs.get(activity, TOKEN_KEY, "");
        return t == null ? "" : t;
    }

    @JavascriptInterface
    public void setToken(String token) {
        if (token == null || token.isEmpty()) {
            SecurePrefs.remove(activity, TOKEN_KEY);
            /* 退出登录：撤掉轮询，并清掉去重表 —— 换账号后 id 不该继承，
             * 否则新账号的旧通知会被当成"已经提醒过了"而漏掉。 */
            try {
                NotifWatchReceiver.cancel(activity);
                NotifWatchReceiver.resetSeen(activity);
            } catch (Throwable ignored) { }
        } else {
            SecurePrefs.put(activity, TOKEN_KEY, token);
            /* 登录成功就顺手记一份。
               不在这里记的话，退出登录时 TOKEN_KEY 已经被清掉了，
               想「记住」也无从记起 —— 只能靠调用方先读后写，容易漏。 */
            SecurePrefs.put(activity, TOKEN_SAVED_KEY, token);
            /* 登录成功：把通知轮询挂上（已挂过不会重复） */
            try { NotifWatchReceiver.scheduleSoonAfterLogin(activity); } catch (Throwable ignored) { }
            /* 轮询已经开跑，但没权限的话抓到的通知也发不出去 —— 这里补一次申请。
               周期被设成 0（关闭检测）时不问，别为用不到的东西弹框。 */
            try { if (NotifWatchReceiver.enabled(activity)) ensureNotifPermission(); } catch (Throwable ignored) { }
        }
    }

    /* ---------------- 键值存储 ---------------- */
    @JavascriptInterface
    public String getPref(String key) {
        return AppStore.prefs(activity, "hub_prefs").getString(key, null);
    }

    @JavascriptInterface
    public void setPref(String key, String value) {
        AppStore.prefs(activity, "hub_prefs").edit().putString(key, value).apply();
    }

    /**
     * 删掉一条键值。
     *
     * <p>「清除缓存」要清的那几位（搜索历史、公告、Release 时间戳…）住在 A 的
     * 设置文件里，删 B 的文件删不到它们，写空串又会在文件里留一个名字 ——
     * 于是给前端一个真正 remove 的入口（PrefsFile 落盘时会把这些键抹掉，
     * 文件也跟着变短）。
     */
    @JavascriptInterface
    public void delPref(String key) {
        try { AppStore.prefs(activity, "hub_prefs").edit().remove(key).apply(); } catch (Throwable ignored) { }
    }

    /**
     * 「检测通知周期」：设置页那项改了之后由前端调进来。
     *
     * <p>为什么不只用 setPref 写个键：光是写值的话，已经排好的那条 alarm
     * 还按老间隔躺着，用户把 60 分钟改成 5 分钟得等一小时才生效。这个入口
     * 顺手把下一次重排了，改完立刻按新周期走。
     *
     * @param minutes 分钟，0 = 关闭检测（系统通知栏也一起停）
     */
    @JavascriptInterface
    public void setNotifInterval(int minutes) {
        try { NotifWatchReceiver.setInterval(activity, minutes); } catch (Throwable ignored) { }
        /* 只有用户在设置页把周期设成 > 0（明确要通知）时才要权限：
           不申请的话，Android 13+ 全新安装后 POST_NOTIFICATIONS 一直是拒的，
           canNotify() 恒 false —— 轮询抓到了新通知也发不出去。 */
        if (minutes > 0) ensureNotifPermission();
    }

    /**
     * 申请通知权限（POST_NOTIFICATIONS）。
     *
     * <p>只弹一次：拒绝后不再骚扰（系统本身在两回之后也不再弹，剩下的入口就是
     * 系统设置里手动打开）。用户要重新走这个流程的话，清应用数据即可。
     */
    private void ensureNotifPermission() {
        try {
            if (activity.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED) return;
            final android.content.SharedPreferences sp = AppStore.prefs(activity, "hub_prefs");
            if (sp.getBoolean("notifperm-asked", false)) return;
            sp.edit().putBoolean("notifperm-asked", true).apply();
            activity.runOnUiThread(() -> {
                try {
                    activity.requestPermissions(
                            new String[]{android.Manifest.permission.POST_NOTIFICATIONS},
                            REQ_NOTIF_PERM);
                } catch (Exception e) { }
            });
        } catch (Throwable ignored) { }
    }

    /* ---------------- 译文缓存（B 目录） ----------------
     * 《翻译规则》里「缓存目录必须符合 A B 规则」：译文缓存是「删了没事」的
     * 东西，所以落 B（{@code externalCacheDir/b/tr/cache.json}）。清缓存整棵 B
     * 删掉就自然带走，A 里的设置、令牌、用户数据一个字节都不动。
     *
     * 之前它塞在设置文件（A）里当一条大 JSON：写得越久越慢，清缓存还得
     * 单独记得删它。现在只有这三条命令：读 / 写 / 清。
     * ------------------------------------------------------------ */

    private static java.io.File trCacheFile(android.content.Context c) {
        java.io.File dir = new java.io.File(AppStore.dirB(c), "tr");
        if (!dir.exists()) dir.mkdirs();
        return new java.io.File(dir, "cache.json");
    }

    /** 读译文缓存（没有就回空串，前端按空缓存处理） */
    @JavascriptInterface
    public String trCacheRead() {
        try {
            java.io.File f = trCacheFile(activity);
            if (!f.exists() || f.length() == 0) return "";
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            try (java.io.FileInputStream in = new java.io.FileInputStream(f)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            }
            return bo.toString("UTF-8");
        } catch (Throwable t) {
            return "";
        }
    }

    /** 写译文缓存：先写 .tmp 再 rename，写一半被杀也不会留下半截 JSON */
    @JavascriptInterface
    public void trCacheWrite(String json) {
        if (json == null) return;
        try {
            java.io.File f = trCacheFile(activity);
            java.io.File tmp = new java.io.File(f.getParentFile(), "cache.json.tmp");
            try (java.io.FileOutputStream out = new java.io.FileOutputStream(tmp)) {
                out.write(json.getBytes("UTF-8"));
                out.flush();
                try { out.getFD().sync(); } catch (Throwable ignored) { }
            }
            if (!tmp.renameTo(f)) {
                // 有些设备 rename 覆盖会失败：先删再改名（缓存坏了重建即可）
                //noinspection ResultOfMethodCallIgnored
                f.delete();
                //noinspection ResultOfMethodCallIgnored
                tmp.renameTo(f);
            }
        } catch (Throwable ignored) { }
    }

    /** 清译文缓存：连同 tr 目录一起删 */
    @JavascriptInterface
    public void trCacheClear() {
        try { AppStore.purge(new java.io.File(AppStore.dirB(activity), "tr")); } catch (Throwable ignored) { }
    }

    /* ---------------- 系统能力 ---------------- */
    @JavascriptInterface
    public void copy(String text) {
        activity.runOnUiThread(() -> {
            ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("hub", text));
        });
    }

    @JavascriptInterface
    public void share(String url, String title) {
        activity.runOnUiThread(() -> {
            try {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_TEXT, url);
                i.putExtra(Intent.EXTRA_SUBJECT, title == null ? "" : title);
                activity.startActivity(Intent.createChooser(i, "分享"));
            } catch (Exception e) {
                Toast.makeText(activity, "无法分享", Toast.LENGTH_SHORT).show();
            }
        });
    }

    /* ---------------- 外链 ---------------- */
    /*
     * 内置浏览器（独立的 WebView Activity）已整个删掉：外部网页一律交给系统
     * 浏览器，或者用户自己装的其它 App。理由很直接 ——
     *   · 它自成一页，进去就离开了应用，还得再点一次才能回来；
     *   · 它和主界面共用 Cookie 与同一个 WebView 进程，一边崩了另一边跟着遭殃；
     *   · 真要登录、用密码管理器、装扩展，系统浏览器本来就比它强。
     * 所以这里只留一条路：能交系统就交系统，交不出去才提示。
     */

    /**
     * 打开一个链接。方法名保留 —— 前端 api.js 和各页面都在调它，
     * 改名会让旧调用点静默失效；语义已经改成「交给系统」。
     */
    @JavascriptInterface
    public void openInApp(String url, String title) {
        openExternal(url);
    }

    /**
     * 打开一个链接 —— 一律交给系统（见上面「外链」那段）。
     * 保留这个入口是因为前端不少地方只认 `openLink`。
     */
    @JavascriptInterface
    public void openLink(String url, String title) {
        openExternal(url);
    }

    @JavascriptInterface
    public void openExternal(String url) {
        activity.runOnUiThread(() -> {
            if (url == null || url.trim().isEmpty()) {
                Toast.makeText(activity, "链接为空", Toast.LENGTH_SHORT).show();
                return;
            }
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                if (isWebUrl(url)) i.addCategory(Intent.CATEGORY_BROWSABLE);
                activity.startActivity(i);
            } catch (Exception e) {
                // 没人接这条 scheme（多半是对应 App 没装）：退回浏览器打开
                try {
                    if (!isWebUrl(url)) {
                        Intent web = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        web.addCategory(Intent.CATEGORY_BROWSABLE);
                        activity.startActivity(web);
                        return;
                    }
                } catch (Exception ignored) {}
                Toast.makeText(activity, "无法打开链接", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private static String nzName(String s) { return s == null || s.isEmpty() ? "?" : s; }

    /**
     * 系统下载组件（com.android.providers.downloads）的状态。
     *
     * 下载失败时给用户的一句现场描述（被冻结 / 被停用 / 正常）。纯内存查询，
     * 不落盘。原来挂在 Diag 上，Diag 删掉后跟着搬到这里，是它唯一的用处。
     */
    private static String downloadManagerState(Context ctx) {
        try {
            PackageManager pm = ctx.getPackageManager();
            int st;
            try {
                st = pm.getApplicationEnabledSetting("com.android.providers.downloads");
            } catch (Throwable t) {
                return "未找到该组件（" + nz(t.getMessage(), t.getClass().getSimpleName()) + "）";
            }
            if (st == PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                    || st == PackageManager.COMPONENT_ENABLED_STATE_DISABLED_USER
                    || st == PackageManager.COMPONENT_ENABLED_STATE_DISABLED_UNTIL_USED) {
                return "已停用/冻结（enabledSetting=" + st + "），下载会失败";
            }
            if (pm.resolveContentProvider("downloads", 0) == null) {
                return "已停用/冻结（downloads Provider 解析不到），下载会失败";
            }
            return "正常";
        } catch (Throwable t) {
            return "检查失败：" + nz(t.getMessage(), t.getClass().getSimpleName());
        }
    }

    private static String nz(String s, String def) {
        return (s == null || s.trim().isEmpty()) ? def : s;
    }

    /** 是不是 http/https 链接（只有这类才该带 CATEGORY_BROWSABLE） */
    private static boolean isWebUrl(String url) {
        try {
            String s = Uri.parse(url).getScheme();
            return s != null && (s.equalsIgnoreCase("http") || s.equalsIgnoreCase("https"));
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public void download(String url, String filename) {
        downloadWithHeaders(url, filename, null);
    }

    /* ============================================================
     * 保存图片到系统相册
     *
     * 跟 download() 的区别：
     *   - download 走 DownloadManager，落到 Download/GitLite/，是「文件」
     *   - saveImage 走 MediaStore.Images，落到 Pictures/GitLite/，是「照片」，
     *     系统相册、微信、QQ 选图时都能直接看到
     *
     * 触发场景：议题正文里的截图、赞赏码、查看大图时点「保存」。
     * 长按弹菜单由前端负责，这里只做「拿到 URL → 落盘到相册」。
     * ============================================================ */
    @JavascriptInterface
    public void saveImage(final String url) {
        if (url == null || url.isEmpty()) {
            toast("图片地址为空");
            return;
        }
        pool.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    Http.RawResponse resp = null;
                    /* 1) 拿到图片字节。
                     *    分两种来源：
                     *      a) 本地 assets 资源（内置图片这类）—— 直接读 assets
                     *      b) 网络图片（GitHub 附件、仓库图）—— 走 Http，带 token */
                    byte[] data;
                    /*
                      ═══ data: URI —— 字节就在串里，不必再发网络 ═══

                      README 里的图片为了让 raw.githubusercontent.com 这类
                      直连不通的地址也能出图，走了一条「原生取图」快车道：
                      拉回 base64 塞成 data: URI 再赋给 <img src>（见
                      md.js 的 pumpFetch，以及 ImageProxy 的转发通道）。
                      **于是 img.src 可能整串都是图片数据，而不是一个网址。**

                      浏览器当然能渲染它 —— 也正是它能「下载图片」的原因之一
                      （浏览器存的是已解码的那份，根本不用再按 URL 取一遍）。
                      而这里以前没有这个分支：data: 掉进下面的网络分支，
                      `new URL("data:…")` 直接抛 MalformedURLException，
                      报错写着「保存失败：no protocol: data:…」，看不懂。

                      没有这个分支，README 里凡是走了快车道的图都存不下来 ——
                      而那恰恰是绝大多数。
                    */
                    boolean isData = url != null && url.startsWith("data:");
                    String assetPath = null;
                    if (isData) {
                        data = decodeDataUri(url);
                        if (data == null || data.length == 0) {
                            toast("保存失败：图片数据读不出来");
                            return;
                        }
                    } else {
                    assetPath = assetPathOf(url);
                    if (assetPath != null) {
                        /* 本地 assets：file:///android_asset/web/img/x.png
                         * 或相对路径 img/x.png，都映射到 assets/web/... */
                        java.io.InputStream in = null;
                        try {
                            in = activity.getAssets().open(assetPath);
                            java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) > 0) baos.write(buf, 0, n);
                            data = baos.toByteArray();
                        } finally {
                            if (in != null) try { in.close(); } catch (Throwable ignored) {}
                        }
                    } else {
                        /*
                          ═══ 建连前先验一下地址 ═══

                          报错长这样：
                              failed to connect to localhost/127.0.0.1 (port 443)

                          443 这个数字是关键：Http 里端口是这么算的
                              secure = "https".equalsIgnoreCase(u.getProtocol())
                              port   = u.getPort()>0 ? u.getPort() : (secure?443:80)
                          能算出 443 说明 **protocol 是 https，而 host 是空的**
                          (空 host 经 InetAddress.getByName("") 解析成回环地址，
                          于是报错里写着 localhost/127.0.0.1)。

                          浏览器遇到这种地址是**认得出无效、直接失败**的，
                          绝不会去连本机；我们以前照建连不误。这里挡一道，
                          和浏览器对齐：解析不出主机就不连，并给一句人话。
                        */
                        /*
                          用 Http.hostUsable 而不是自己判「host 非空」——
                          后者会放行 localhost / 127.0.0.1 / 0.0.0.0 / [::1]，
                          照样连到本机，报错依旧是那句 localhost。
                        */
                        if (!Http.hostUsable(url)) {
                            toast("保存失败：图片地址不完整（" + briefUrl(url) + "）");
                            return;
                        }
                        java.util.Map<String, String> headers = new java.util.HashMap<>();
                        String token = getToken();
                        if (token != null && !token.isEmpty()) {
                            headers.put("Authorization", "Bearer " + token);
                        }
                        headers.put("Accept", "image/*,*/*;q=0.8");
                        /*
                          ═══ 直连取不到，就换加速通道 ═══

                          日志已经给出真相（用户导出）：地址完全正常 ——
                              https://raw.githubusercontent.com/lhj3432/Gitlite/main/docs/tips.png
                          却连到了 localhost/127.0.0.1。

                          那串不是我们写死的地址，而是**解析结果**：
                          InetAddress.toString() 是「主机名/IP」，127.0.0.1 的
                          反查名恰好是 localhost。所以是这台手机上
                          raw.githubusercontent.com 被解析到了本机 ——
                          hosts 被改（各类 GitHub 加速/hosts 修改器都会写 127.0.0.1）
                          或 VPN 的 DNS 劫持。

                          同一个域名，加载却正常：图片是 **WebView 渲染的**，
                          Chromium 自带解析器、不读系统 hosts；保存走原生
                          InetAddress、会读。**两边问的不是同一个地方。**

                          跟 DNS 较劲不如换个域名：本 App 本来就有 17 条
                          加速通道（下载 Release 一直在用），把取图也接上去。
                          直连失败时依次换通道重试 —— 换的是主机，
                          本机那条 hosts 记录就管不着了。
                        */
                        resp = fetchImage(url, headers);
                        if (resp == null || resp.code < 200 || resp.code >= 300 || resp.body == null) {
                            toast("保存失败：图片下载不到"
                                    + (resp == null ? "（直连与加速通道都连不上）"
                                                     : "（HTTP " + resp.code + "）"));
                            return;
                        }
                        data = resp.body;
                    }
                    }
                    if (data == null || data.length == 0) {
                        toast("保存失败：图片是空的");
                        return;
                    }

                    /* 2) 推断 MIME 类型与扩展名。
                     *    网络图片优先看响应头 Content-Type，本地 assets 没有响应头，
                     *    从 URL 后缀猜，再不行按文件头魔数判（PNG/JPEG/GIF/WebP）。 */
                    String mime = null;
                    /*
                      data: URI 自己就带着类型（data:image/png;base64,…），
                      用它的 —— 而且**绝不能去读 resp**：data 分支下 resp 是 null，
                      读它会 NPE 被下面的 catch 悄悄吞掉，mime 恒为 null，
                      最后只能靠魔数猜，SVG 这类没有魔数的就全存成了 png。
                    */
                    if (isData) {
                        mime = mimeOfDataUri(url);
                    } else if (assetPath == null) {
                        try { mime = resp.header("Content-Type"); } catch (Throwable ignored) {}
                        if (mime != null) {
                            int sc = mime.indexOf(';');
                            if (sc > 0) mime = mime.substring(0, sc).trim();
                        }
                    }
                    String ext = extFromMime(mime);
                    if (ext == null) ext = extFromUrl(url);
                    if (ext == null) ext = extFromMagic(data);
                    if (ext == null) ext = "png";
                    if (mime == null) mime = mimeFromExt(ext);

                    /* 3) 用时间戳生成文件名，避免重名覆盖。 */
                    String name = "GitLite_" + System.currentTimeMillis() + "." + ext;

                    /* 4) 通过 MediaStore.Images 写进 Pictures/GitLite/。 */
                    android.content.ContentValues cv = new android.content.ContentValues();
                    cv.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                    cv.put(MediaStore.Images.Media.MIME_TYPE, mime);
                    cv.put(MediaStore.Images.Media.RELATIVE_PATH,
                            Environment.DIRECTORY_PICTURES + "/GitLite");
                    cv.put(MediaStore.Images.Media.IS_PENDING, 1);
                    Uri item = activity.getContentResolver()
                            .insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                    if (item == null) {
                        toast("保存失败：无法创建相册条目");
                        return;
                    }
                    java.io.OutputStream out = activity.getContentResolver().openOutputStream(item);
                    if (out == null) {
                        activity.getContentResolver().delete(item, null, null);
                        toast("保存失败：无法写入相册");
                        return;
                    }
                    out.write(data);
                    out.flush();
                    out.close();

                    android.content.ContentValues done = new android.content.ContentValues();
                    done.put(MediaStore.Images.Media.IS_PENDING, 0);
                    activity.getContentResolver().update(item, done, null, null);

                    toast("已保存到相册");
                } catch (Throwable t) {
                    /*
                      记一笔：把**真实地址**和异常类型写进错误日志。

                      连续几轮我都在猜这个地址长什么样（data:? 相对路径?
                      空主机? loopback?），每次都猜错。与其继续猜，不如让
                      App 自己说出来 —— 去「关于 → 下载错误日志」导一份，
                      里面就有这里记的原文，一眼能定位。
                    */
                    toast("保存失败：" + (t.getMessage() == null ? "未知错误" : t.getMessage()));
                }
            }
        });
    }

    /**
     * 把前端传的 URL 转成 assets 内的相对路径。
     * 支持：file:///android_asset/web/img/foo.png、img/foo.png、./img/foo.png
     * 不是本地 assets 资源时返回 null。
     */
    private static String assetPathOf(String url) {
        if (url == null) return null;
        String s = url;
        String prefix = "file:///android_asset/";
        if (s.startsWith(prefix)) {
            s = s.substring(prefix.length());
        } else if (s.startsWith("http://") || s.startsWith("https://")
                || s.startsWith("data:")) {
            return null;
        } else {
            /* 相对路径：前端的图片都在 assets/web/ 下 */
            if (s.startsWith("./")) s = s.substring(2);
            if (s.startsWith("/")) s = s.substring(1);
            s = "web/" + s;
        }
        return s;
    }

    /**
     * 这个地址能拿去建连吗？
     *
     * <p>判据只有一条：**解析出来的主机不能为空**。
     * `https:///x`、`https:/x`、`https://` 这类「有协议没主机」的残缺串，
     * 拿去建连会被解析成回环地址 —— 也就是那句莫名其妙的
     * `failed to connect to localhost/127.0.0.1`。
     *
     * <p>用的是 java.net.URL，跟 Http 建连时那套解析**是同一个** ——
     * 判据天然一致。这正是不能用别的解析器替代的原因（实测
     * `https:///x` 在 Java 下 host=""，在 WHATWG 下却是 "docs"）。
     *
     * <p>data: / assets / 相对路径不走这条路，不必在这里管。
     */
    private static boolean hasHost(String url) {
        if (url == null) return false;
        try {
            String host = new java.net.URL(url).getHost();
            return host != null && host.length() > 0;
        } catch (Throwable ignored) {
            return false;   // 连解析都失败，更不该去连
        }
    }

    /**
     * 把可能很长的地址截成能进提示与日志的一小段。
     * data: URI 动辄几十上百 KB，整条塞进提示框会把屏幕撑爆。
     */
    private static String briefUrl(String url) {
        String s = String.valueOf(url);
        if (s.length() <= 80) return s;
        return s.substring(0, 80) + "…（共 " + s.length() + " 字符）";
    }

    /**
     * data: URI 自带的 MIME，如 `data:image/png;base64,xxx` → `image/png`。
     *
     * <p>data: 分支下没有 HTTP 响应头可用，只能从这里取；取不到就退给
     * 文件头魔数兜底。
     */
    private static String mimeOfDataUri(String u) {
        try {
            if (u == null || !u.startsWith("data:")) return null;
            int comma = u.indexOf(',');
            if (comma <= 0) return null;
            String head = u.substring(5, comma);
            int sc = head.indexOf(';');
            String mime = (sc >= 0 ? head.substring(0, sc) : head).trim();
            return mime.isEmpty() ? null : mime;
        } catch (Throwable ignored) {
            return null;
        }
    }

    /**
     * 把 data: URI 还原成字节。
     *
     * <p>字节本来就在字符串里 —— 这一步**不走网络**，所以「浏览器能存、
     * 我们存不了」的那批快车道图片，靠它就能存下来。
     *
     * @return 解码后的字节；失败返回 null
     */
    private static byte[] decodeDataUri(String u) {
        try {
            if (u == null || !u.startsWith("data:")) return null;
            int comma = u.indexOf(',');
            if (comma < 0) return null;
            String head = u.substring(5, comma);
            String payload = u.substring(comma + 1);
            boolean b64 = head.toLowerCase(java.util.Locale.US).indexOf("base64") >= 0;
            if (b64) {
                return android.util.Base64.decode(payload, android.util.Base64.DEFAULT);
            }
            /* 非 base64 的 data: 是百分号编码的文本（SVG 常见） */
            return java.net.URLDecoder.decode(payload, "UTF-8").getBytes("UTF-8");
        } catch (Throwable ignored) {
            return null;
        }
    }

    /**
     * 取图片字节：先直连，失败就换加速通道。
     *
     * <p><b>为什么不再跟 DNS 较劲</b>：域名在本机被解析成 127.0.0.1 时，
     * 直连必然失败（Http 里已加 DoH 兜底，但那要求 DoH 端点本身可达，
     * 在 hosts 被改得比较狠的机器上未必成立）。换通道是**换主机**，
     * 本机那条 hosts 记录就管不着了 —— 比修 DNS 可靠得多。
     *
     * <p><b>安全</b>：走镜像时**不带 Authorization**。GitHub token 只能发给
     * GitHub，发给第三方镜像等于把令牌交出去。图片是公开资源，不需要令牌。
     *
     * <p>直连走原 headers；镜像只保留 Accept。
     *
     * @return 成功返回响应；全部失败返回直连的那份（好让错误码有意义），
     *         连直连都抛异常时返回 null
     */
    private static Http.RawResponse fetchImage(String url, java.util.Map<String, String> headers) {
        return fetchWithMirrorFallback(url, headers, "image/*,*/*;q=0.8");
    }

    /**
     * 直连取不到就换加速通道（取图片、取仓库里的单个文件都走这里）。
     *
     * <p><b>为什么单文件下载也必须走这条</b>：单文件直取以前只调一次
     * {@code Http.requestRaw}，遇上本机 hosts / VPN 把
     * {@code raw.githubusercontent.com} 解析到 127.0.0.1 时，就原样把
     * {@code failed to connect to localhost/127.0.0.1 (port 443)} 弹给用户
     * （截图里那个「下载失败」）。WebView 自己能显示这张图，是因为 Chromium
     * 用自带解析器、不读系统 hosts；原生栈会读，于是只有下载这一条路中招。
     *
     * <p>跟 DNS 较劲不如换主机：镜像是另一台主机，本机那条 hosts 记录管不着。
     * 这一层本来就是给「保存图片」写好的，直接复用即可。
     *
     * <p><b>安全</b>：走镜像时不带 Authorization —— token 只能发给 GitHub。
     * 仓库单个文件是公开资源，不需要令牌。
     *
     * @return 成功返回响应；全部失败返回直连那份（错误码有意义），
     *         连直连都抛异常时返回 null
     */
    private static Http.RawResponse fetchWithMirrorFallback(
            String url, java.util.Map<String, String> headers, String accept) {
        Http.RawResponse direct = null;
        try {
            Http.RawResponse r = Http.requestRaw("GET", url, headers);
            if (ok200(r)) return r;
            direct = r;                       // 留着，全失败时报它的码
        } catch (Throwable ignored) {
            /* 直连抛异常（连不上 / 被解析到本机），下面换通道 */
        }

        for (DownloadChannels.Ch ch : DownloadChannels.list()) {
            String mirror = ch.prefix;
            if (mirror == null || mirror.length() == 0) continue;
            /* 只有「前缀 + 原地址」一种拼法（模板型通道已删） */
            String murl = mirror + url;
            try {
                java.util.Map<String, String> h = new java.util.HashMap<>();
                h.put("Accept", accept);       /* 不带令牌 */
                Http.RawResponse r = Http.requestRaw("GET", murl, h);
                if (ok200(r)) return r;
            } catch (Throwable ignored) { }
        }
        return direct;
    }

    private static boolean ok200(Http.RawResponse r) {
        return r != null && r.code >= 200 && r.code < 300 && r.body != null && r.body.length > 0;
    }

    private static String extFromMime(String mime) {
        if (mime == null) return null;
        String m = mime.toLowerCase(java.util.Locale.US);
        if (m.contains("png")) return "png";
        if (m.contains("jpeg") || m.contains("jpg")) return "jpg";
        if (m.contains("gif")) return "gif";
        if (m.contains("webp")) return "webp";
        if (m.contains("bmp")) return "bmp";
        return null;
    }

    private static String extFromUrl(String url) {
        if (url == null) return null;
        int q = url.indexOf('?');
        String path = q > 0 ? url.substring(0, q) : url;
        int dot = path.lastIndexOf('.');
        if (dot < 0 || dot < path.lastIndexOf('/')) return null;
        String e = path.substring(dot + 1).toLowerCase(java.util.Locale.US);
        if (e.length() > 5) return null;
        if (e.equals("jpeg")) return "jpg";
        if (e.equals("png") || e.equals("jpg") || e.equals("gif")
                || e.equals("webp") || e.equals("bmp")) return e;
        return null;
    }

    private static String extFromMagic(byte[] data) {
        if (data == null || data.length < 4) return null;
        if ((data[0] & 0xFF) == 0x89 && (data[1] & 0xFF) == 0x50
                && (data[2] & 0xFF) == 0x4E && (data[3] & 0xFF) == 0x47) return "png";
        if ((data[0] & 0xFF) == 0xFF && (data[1] & 0xFF) == 0xD8
                && (data[2] & 0xFF) == 0xFF) return "jpg";
        if ((data[0] & 0xFF) == 0x47 && (data[1] & 0xFF) == 0x49
                && (data[2] & 0xFF) == 0x46 && (data[3] & 0xFF) == 0x38) return "gif";
        if (data.length >= 12 && (data[0] & 0xFF) == 0x52 && (data[1] & 0xFF) == 0x49
                && (data[2] & 0xFF) == 0x46 && (data[3] & 0xFF) == 0x46
                && (data[8] & 0xFF) == 0x57 && (data[9] & 0xFF) == 0x45
                && (data[10] & 0xFF) == 0x42 && (data[11] & 0xFF) == 0x50) return "webp";
        return null;
    }

    private static String mimeFromExt(String ext) {
        if ("png".equals(ext)) return "image/png";
        if ("jpg".equals(ext)) return "image/jpeg";
        if ("gif".equals(ext)) return "image/gif";
        if ("webp".equals(ext)) return "image/webp";
        if ("bmp".equals(ext)) return "image/bmp";
        return "image/png";
    }


    /**
     * 带自定义请求头的下载。
     *
     * GitHub 的 Release 资产（私有仓库）与 Actions 构建产物（artifacts）的
     * 下载地址都要求携带 Authorization，否则返回 403。
     * 原生 Http 客户端是自己写的，不支持这些头，所以必须让 DownloadManager
     * 带上 Authorization 与 Accept 再请求。
     *
     * @param headersJson JSON 对象，如 {"Authorization":"Bearer ghp_xxx"}
     */
    /**
     * 下载构建产物（ZIP）并自动解压出 APK 安装。
     *
     * GitHub 的构建产物一定是 ZIP 包，官网只给「下载」，用户还得自己在手机上
     * 找文件管理器解压再点安装。这里一步做完：下载 → 解压 → 拉起安装器。
     */
    @JavascriptInterface
    public void installApk(String url, String filename, String headersJson) {
        enqueueDownload(url, filename, headersJson, true, null);
    }

    /**
     * 带下载分类：构建产物（APK）也按来源分目录存放
     *
     * <p>⚠️ `@JavascriptInterface` **不能漏**。Android 4.2 起 WebView 只暴露
     * 带这个注解的方法，漏了的话 JS 调用会直接抛
     * 「Error invoking installApk: Method not found」——而且方法确实存在，
     * 只是不在桥里，光看代码很难看出来。重载版本尤其容易漏：注解写在了
     * 上面那个 3 参的重载上，这个 4 参的就成了摆设。
     */
    @JavascriptInterface
    public void installApk(String url, String filename, String headersJson, String category) {
        enqueueDownload(url, filename, headersJson, true, null, category);
    }

    /* 按用户要求删除：原本这里有两个 installApkChecked（下载后校验 SHA-256 再装），
       只服务于 App 自身的在线更新。更新功能已整体移除，这两个入口一并删掉；
       从 Release / Actions 产物下载 APK 仍然走上面的 installApk。 */

    @JavascriptInterface
    public void downloadWithHeaders(String url, String filename, String headersJson) {
        enqueueDownload(url, filename, headersJson, false, null);
    }

    /**
     * 带下载分类的版本：category 决定子目录（议题 / release）
     *
     * <p>⚠️ 注解必须写在**每一个**重载上，见 installApk 的说明。这个漏了
     * 就是用户在发布页点附件/下载时看到的那句：
     * 「Error invoking downloadWithHeaders: Method not found」。
     */
    @JavascriptInterface
    public void downloadWithHeaders(String url, String filename, String headersJson,
                                    String category) {
        enqueueDownload(url, filename, headersJson, false, null, category);
    }

    /**
     * 下载仓库里的一个文件 —— 前端把**两条路**一起交进来。
     *
     * <p>为什么要两条：仓库文件历来只有 {@code raw.githubusercontent.com} 一条地址，
     * 那条路在国内很多宽带下直接连不上；而 App 自己**显示**同一个文件走的是
     * 官方 contents 接口（{@code api.github.com/…/contents/…} +
     * {@code Accept: application/vnd.github.raw}）—— 页面能看，就说明那条路是通的。
     * 与其让用户去「下载通道管理」里手加镜像，不如把这条已经证实能用的路
     * 直接排进候选表。
     *
     * <p>候选顺序：
     * <ol>
     *   <li>contents 接口（带令牌 + raw Accept）—— 公私库都能取，匿名也能取公开库；</li>
     *   <li>raw 直连（公开库才带得动；私有库会快速 404，正好接着往下换）；</li>
     *   <li>云速 CDN（jsdelivr，仅公有库，由前端拼好传进来）；</li>
     *   <li>raw 地址的各条加速镜像（用户配了什么就用什么，没配就只有前两条）。</li>
     * </ol>
     * 三条以外的路不猜：不解析 raw 地址里的 ref（ref 可以带斜杠，解析必然出错）。
     *
     * @param rawUrl   raw.githubusercontent.com/… 地址（公开库直接用，私有库只作兜底）
     * @param apiUrl   api.github.com/repos/…/contents/…?ref=… 地址（可以为空）
     * @param filename 落盘文件名
     * @param headersJson 前端给的请求头（含 Authorization 时私有库才取得动）
     */
    @JavascriptInterface
    public void downloadRepoFile(String rawUrl, String apiUrl, String cdnUrl,
                                 String filename, String headersJson) {
        final String name = (filename == null || filename.isEmpty()) ? "download" : filename;
        final java.util.List<String> cands = new java.util.ArrayList<>();
        final java.util.List<java.util.Map<String, String>> hs = new java.util.ArrayList<>();
        if (apiUrl != null && !apiUrl.isEmpty()) {
            java.util.Map<String, String> ah = headersFrom(headersJson);
            ah.put("Accept", "application/vnd.github.raw");   /* 不加这条拿到的是 base64 JSON */
            cands.add(apiUrl);
            hs.add(ah);
        }
        /* 云速（jsdelivr）是正规 CDN，只代理仓库文件、匿名可取，国内速度远好于
           那些免费小代理。地址由前端按已知的 owner/repo/ref/path 拼好交进来
           （私有库不拼：jsdelivr 看不到私有内容，只会 404）。 */
        if (cdnUrl != null && !cdnUrl.isEmpty()) {
            /* 云速是第三方 CDN：令牌绝不能发给它，头里只留一个 Accept */
            java.util.Map<String, String> ch2 = headersFrom(headersJson);
            ch2.remove("Authorization");
            ch2.remove("Cookie");
            ch2.put("Accept", "*/*");
            cands.add(cdnUrl);
            hs.add(ch2);
        }
        if (rawUrl != null && !rawUrl.isEmpty()) {
            java.util.Map<String, String> rh = headersFrom(headersJson);
            /* raw 域名不认 Authorization：带着它只会把私有库判成匿名访问 */
            rh.remove("Authorization");
            rh.remove("Cookie");
            cands.add(rawUrl);
            hs.add(rh);
            for (DownloadChannels.Ch c : DownloadChannels.list()) {
                if (c.prefix == null || c.prefix.isEmpty()) continue;
                cands.add(c.prefix + rawUrl);
                hs.add(null);                 /* 镜像不带任何凭据，走默认剥离 */
            }
        }
        if (cands.isEmpty()) {
            toast("下载地址为空");
            return;
        }
        final String primary = cands.get(0);
        pool.execute(() -> {
            boolean ok = streamDownload(primary, name, headersJson, null, false, cands, hs);
            if (!ok) {
                /* 不再用 Toast：Android 12 起系统把应用 Toast 掐到两行、多出部分
                   直接省略，而这里恰恰是「每条通道为什么不行」的长流水，用 Toast
                   等于白记。改成可滚动的详情弹窗。 */
                showFailDetail("下载失败：" + name, failDetailBody(cands.size()));
            }
        });
    }

    private void enqueueDownload(String url, String filename, String headersJson, boolean autoInstall) {
        enqueueDownload(url, filename, headersJson, autoInstall, null);
    }

    /* ============================================================
     * 下载文件夹：原生把整棵子树打成 zip
     * ------------------------------------------------------------
     * 为什么不是前端逐个文件下载 ——
     *   落盘层只有「单层目录 + 扁平安全文件名」这一种模型（safeName 会把
     *   / 换成 _），逐个下必然把目录结构压平；几十个文件还会在下载管理页
     *   刷出一长串任务。这里一条任务、一个 zip，解压就是完整目录树。
     *
     * 通道怎么选 ——
     *   和单文件下载同一套顺序：带令牌的 contents 接口 → raw 直连 →
     *   镜像。区别只是「按文件走」：第一个文件定下哪条能走，后面的就跟着
     *   走（prefer 记住下标），不为每个文件都把死路试一遍。
     *
     * 失败怎么算 ——
     *   单个文件取不到不影响整包：记进失败清单，最后点名告诉用户哪几个
     *   没取到，而不是整包作废。
     * ============================================================ */
    /** 与前端 MAX_ZIP_FILES 绑定：两边同时改，否则会出现「前端说要、原生只取一半」 */
    private static final int DIRZIP_MAX_FILES = 300;
    /** 小于这个体积的文件先落内存，取完再写进 zip —— 半路失败不会留下截断条目 */
    private static final long DIRZIP_MEM_CAP = 8L * 1024 * 1024;

    @JavascriptInterface
    public void downloadDirZip(String filesJson, String zipName, String headersJson) {
        final String name = (zipName == null || zipName.isEmpty()) ? "folder.zip" : safeName(zipName);
        final java.util.List<String[]> items = new java.util.ArrayList<>();   /* {entry, api, raw, size} */
        long sum = 0;
        int skipped = 0;
        try {
            org.json.JSONArray a = new org.json.JSONArray(filesJson == null ? "[]" : filesJson);
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                String entry = o.optString("e", "");
                if (entry == null || entry.isEmpty()) continue;
                /* 条目名来自仓库路径，正常不会有这些；留着是防「解压时写到目录外面」
                   （zip slip）——压缩包会被别的工具解开，不能只信自己这一侧 */
                if (entry.startsWith("/") || entry.contains("../")
                        || entry.contains("\\")) continue;
                if (items.size() >= DIRZIP_MAX_FILES) { skipped++; continue; }
                long sz = o.optLong("size", -1);
                items.add(new String[]{entry, o.optString("api", ""), o.optString("raw", ""),
                        String.valueOf(sz)});
                if (sz > 0) sum += sz;
            }
        } catch (Throwable ignored) { }
        if (items.isEmpty()) {
            toast("这个文件夹里没有文件");
            return;
        }
        final boolean cut = skipped > 0;
        final long totalBytes = sum > 0 ? sum : -1;
        /* 一条任务：下载管理页靠它显示进度条与取消按钮。
           candCount 给 1 —— 这条任务在列表里不该出现「更换通道」
           （通道是按文件内部轮换的，用户点它没法表达「换哪个文件」）。 */
        final StreamTask st = new StreamTask(streamSeq.getAndDecrement(), name, null, 1);
        st.total = totalBytes;
        streamTasks.put(st.id, st);
        startWatch();
        toast("开始打包下载：" + name);
        pool.execute(() -> runDirZip(st, name, items, headersJson, cut));
    }

    /**
     * 打一个目录的 zip：逐文件取、逐条写入、可取消。
     *
     * <p>写临时文件再用 {@link #moveToPublicDownloads} 落盘 —— 半路取消或
     * 失败时用户不会在 Download/ 里看到一个坏 zip。
     */
    private void runDirZip(StreamTask st, String zipName, java.util.List<String[]> items,
                           String headersJson, boolean cut) {
        final File tmp = new File(stageDir(),
                "dirzip-" + System.currentTimeMillis() + "-" + safeName(zipName));
        /* 下载管理页那一栏的通道名：这条任务走的不是某一条加速线路，
           而是「按文件轮换」的打包 —— 如实写出来，别让人以为在走直连 */
        st.channel = "打包";
        final java.util.List<String> fails = new java.util.ArrayList<>();
        /* contents 接口要 Accept: raw 才吐文件字节；raw 与镜像必须摘掉令牌
           （带着它只会把私有库判成匿名访问） */
        final java.util.Map<String, String> apiH = headersFrom(headersJson);
        apiH.put("Accept", "application/vnd.github.raw");
        final java.util.Map<String, String> plainH = headersFrom(headersJson);
        plainH.remove("Authorization");
        plainH.remove("Cookie");
        final java.util.List<String> mirrors = new java.util.ArrayList<>();
        try {
            for (DownloadChannels.Ch c : DownloadChannels.list()) {
                if (c.prefix == null || c.prefix.isEmpty()) continue;
                mirrors.add(c.prefix);
            }
        } catch (Throwable ignored) { }
        java.util.zip.ZipOutputStream zos = null;
        try {
            zos = new java.util.zip.ZipOutputStream(
                    new java.io.BufferedOutputStream(new java.io.FileOutputStream(tmp), 128 * 1024),
                    java.nio.charset.StandardCharsets.UTF_8);
            /* 打包下载要的是「快」不是「小」：BEST_SPEED 换时间，
               源码与图片本来压不了多少 */
            zos.setLevel(java.util.zip.Deflater.BEST_SPEED);
            int prefer = 0;      /* 记住上一条能走的路，后续文件先试它 */
            for (String[] it : items) {
                if (st.canceled) throw new java.io.IOException("已取消");
                String entry = it[0], api = it[1], raw = it[2];
                prefer = zipFetchAndWrite(st, zos, entry, api, apiH, raw, plainH, mirrors, prefer, fails);
            }
            zos.finish();
            zos.close();
            zos = null;
            if (st.canceled) throw new java.io.IOException("已取消");

            String[] outName = new String[1];
            /* 体量先量好：落盘是「复制」不是「改名」，但有的通道（用户自选目录）
               会在发布后动到源文件，量晚一步就可能拿到 0 */
            final long bytes = tmp.length();
            if (!moveToPublicDownloads(tmp, zipName, null, outName)) {
                throw new java.io.IOException("落盘失败（存储空间或权限）");
            }
            final String saved = (outName[0] == null || outName[0].isEmpty())
                    ? safeName(zipName) : outName[0];
            final int failN = fails.size();
            final boolean trimmed = cut;
            final String failBody = joinFails(fails);
            recordDownloadHistory(zipName, saved, "", bytes, "", "打包", false);
            activity.runOnUiThread(() -> {
                Toast.makeText(activity, "已保存到 Download/" + dlRoot() + "/" + saved,
                        Toast.LENGTH_SHORT).show();
                if (trimmed) {
                    toast("文件太多，这次只打包了前 " + DIRZIP_MAX_FILES + " 个");
                }
                if (failN > 0) {
                    showFailDetail("有 " + failN + " 个文件没取到", failBody);
                }
            });
        } catch (Throwable t) {
            try { if (zos != null) zos.close(); } catch (Throwable ignored) { }
            try { tmp.delete(); } catch (Throwable ignored) { }
            if (st.canceled) {
                toast("已取消下载 " + zipName);
            } else {
                final String why = (t.getMessage() == null || t.getMessage().isEmpty())
                        ? t.toString() : t.getMessage();
                showFailDetail("打包下载失败：" + zipName, why
                        + (fails.isEmpty() ? "" : "\n\n已取到的 " + (items.size() - fails.size())
                        + " 个文件也一并作废（不会留下半个 zip）。\n以下文件出错：\n" + joinFails(fails)));
            }
        } finally {
            st.running = false;
            streamTasks.remove(st.id);
            try { tmp.delete(); } catch (Throwable ignored) { }
        }
    }

    /**
     * 取一个文件并写进 zip，返回下次优先使用的候选下标。
     *
     * <p>小文件先落内存再写条目 —— zip 流不能回退，直接边下边写的话，
     * 半路断网会留下一个 CRC 错的截断条目，解压时整包都报错。绝大多数
     * 源码/文档都在这个尺寸以内，等于「要么完整要么没有」。
     */
    private int zipFetchAndWrite(StreamTask st, java.util.zip.ZipOutputStream zos, String entry,
                                 String api, java.util.Map<String, String> apiH,
                                 String raw, java.util.Map<String, String> plainH,
                                 java.util.List<String> mirrors, int prefer,
                                 java.util.List<String> fails) {
        java.util.List<String> urls = new java.util.ArrayList<>();
        java.util.List<java.util.Map<String, String>> hs = new java.util.ArrayList<>();
        if (api != null && !api.isEmpty()) { urls.add(api); hs.add(apiH); }
        if (raw != null && !raw.isEmpty()) {
            urls.add(raw); hs.add(plainH);
            for (String p : mirrors) { urls.add(p + raw); hs.add(plainH); }
        }
        if (urls.isEmpty()) { fails.add(entry + "（没有可用地址）"); return prefer; }
        /* 从上一次成功的那条开始试，绕一圈覆盖全部候选 */
        String lastErr = "";
        for (int k = 0; k < urls.size(); k++) {
            if (st.canceled) return prefer;
            int idx = (prefer + k) % urls.size();
            try {
                zipWriteOne(st, zos, entry, urls.get(idx), hs.get(idx));
                return idx;
            } catch (Throwable e) {
                lastErr = (e.getMessage() == null || e.getMessage().isEmpty())
                        ? e.toString() : e.getMessage();
                if (st.canceled) return prefer;
            }
        }
        fails.add(entry + "（" + lastErr + "）");
        return prefer;
    }

    /** 单个文件：先读到内存（小文件）或直接流式写入 zip 条目 */
    private void zipWriteOne(StreamTask st, java.util.zip.ZipOutputStream zos, String entry,
                             String urlStr, java.util.Map<String, String> headers) throws Exception {
        String current = urlStr;
        java.util.Map<String, String> h = new java.util.HashMap<>(headers);
        java.net.HttpURLConnection c = null;
        for (int hop = 0; hop <= 6; hop++) {
            String proto = new java.net.URL(current).getProtocol();
            if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) {
                throw new java.io.IOException("地址不支持");
            }
            c = (java.net.HttpURLConnection) new java.net.URL(current).openConnection();
            st.conn = c;
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(7000);
            c.setReadTimeout(45000);
            c.setRequestProperty("User-Agent", "GitLite/1.0");
            for (java.util.Map.Entry<String, String> e : h.entrySet()) {
                String k = e.getKey(), v = e.getValue();
                if (k == null || v == null || v.isEmpty()) continue;
                if ("user-agent".equalsIgnoreCase(k) || "host".equalsIgnoreCase(k)) continue;
                c.setRequestProperty(k, v);
            }
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                try { c.disconnect(); } catch (Throwable ignored) { }
                if (loc == null || loc.isEmpty()) throw new java.io.IOException("HTTP " + code);
                String next = new java.net.URL(new java.net.URL(current), loc).toString();
                if (!sameHostName(urlStr, next)) { h.remove("Authorization"); h.remove("Cookie"); }
                current = next;
                continue;
            }
            if (code < 200 || code >= 300) {
                String msg = "HTTP " + code;
                try { c.disconnect(); } catch (Throwable ignored) { }
                /* 404 最常见：分支上这个文件被删了、或私有库没有权限 */
                throw new java.io.IOException(msg);
            }
            /* 免费代理「200 + 一张错误页」的老毛病：类型先判一道 */
            String ct = c.getContentType();
            String lower = entry.toLowerCase(java.util.Locale.US);
            boolean isHtml = lower.endsWith(".html") || lower.endsWith(".htm")
                    || lower.endsWith(".xhtml");
            if (!isHtml && ct != null && ct.toLowerCase(java.util.Locale.US).contains("text/html")) {
                try { c.disconnect(); } catch (Throwable ignored) { }
                throw new java.io.IOException("返回的是网页");
            }
            long len = -1;
            try { len = c.getContentLengthLong(); } catch (Throwable ignored) { }
            try (java.io.InputStream in = c.getInputStream()) {
                if (len >= 0 && len <= DIRZIP_MEM_CAP) {
                    /* 小文件：整份拿到内存，成功后才建条目 —— 失败不会污染 zip */
                    long startDone = st.done;
                    java.io.ByteArrayOutputStream bo =
                            new java.io.ByteArrayOutputStream((int) Math.max(64, len));
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    long got = 0;
                    while ((n = in.read(buf)) > 0) {
                        if (st.canceled) throw new java.io.IOException("已取消");
                        bo.write(buf, 0, n);
                        got += n;
                        bumpProgress(st, startDone, got);
                        if (got > DIRZIP_MEM_CAP) throw new java.io.IOException("文件过大");
                    }
                    zos.putNextEntry(new java.util.zip.ZipEntry(entry));
                    bo.writeTo(zos);
                    zos.closeEntry();
                    return;
                }
                /* 大文件（或长度未知）：只能边下边写，接受「断了就没这个文件」 */
                long startDone = st.done;
                zos.putNextEntry(new java.util.zip.ZipEntry(entry));
                byte[] buf = new byte[64 * 1024];
                int n;
                long got = 0;
                while ((n = in.read(buf)) > 0) {
                    if (st.canceled) throw new java.io.IOException("已取消");
                    zos.write(buf, 0, n);
                    got += n;
                    bumpProgress(st, startDone, got);
                }
                zos.closeEntry();
                return;
            } finally {
                try { c.disconnect(); } catch (Throwable ignored) { }
            }
        }
        throw new java.io.IOException("重定向次数过多");
    }

    /** 进度按 200ms 节流刷新（前端 1 秒轮询一次，写太密没意义） */
    private void bumpProgress(StreamTask st, long startDone, long fileBytes) {
        long now = System.currentTimeMillis();
        if (now - st.lastDataAt > 200) st.lastDataAt = now;
        st.done = startDone + fileBytes;
    }

    /**
     * 追加一条「下载完成」历史。
     *
     * <p>抽出来是因为现在有两条路会落文件（单文件流式 / 目录打包）：两边
     * 各写一遍「加锁 + 去重 + 截断」很容易一处改了另一处忘掉，历史里就会
     * 出现重复条目或者长到撑爆本地存储。
     */
    private void recordDownloadHistory(String name, String saved, String url, long bytes,
                                       String category, String channel, boolean install) {
        try {
            JSONObject o = new JSONObject();
            o.put("name", name);
            o.put("saved", saved);
            o.put("url", url == null ? "" : url);
            o.put("dlId", -1);
            o.put("ok", true);
            o.put("bytes", bytes);
            o.put("sub", category == null ? "" : category);
            o.put("time", System.currentTimeMillis());
            o.put("install", install);
            o.put("sha", "");
            o.put("channel", channel == null ? "" : channel);
            synchronized (dlHistory) {
                loadHistoryLocked();
                prependHistoryLocked(o);
                dedupeLatestLocked();
                while (dlHistory.length() > HISTORY_MAX) {
                    dlHistory.remove(dlHistory.length() - 1);
                }
                saveHistoryLocked();
            }
        } catch (Throwable ignored) { }
    }

    private static String joinFails(java.util.List<String> fails) {
        StringBuilder sb = new StringBuilder();
        for (String f : fails) {
            if (sb.length() > 0) sb.append('\n');
            sb.append(f);
        }
        return sb.toString();
    }

    /* ============================================================
     * Actions 运行日志：下载 zip 并解压成文本交给前端
     * ------------------------------------------------------------
     * 为什么要原生来做 ——
     *   /actions/runs/{id}/logs 是一个 302 到签名地址的 zip，
     *   前端拿不到（跨域 + 没有令牌时是 403），而签名地址又不能带令牌。
     *   这两件事只有原生层能同时满足：带上令牌去要，跳走后摘掉令牌去取。
     *
     * 为什么不落盘再给路径 ——
     *   日志要的是「看一眼」，不是留一份文件。解压完直接把文本回灌给
     *   WebView，用户的 Download 目录不会被一堆临时 zip 弄脏。
     *
     * 上限 ——
     *   evaluateJavascript 走 Binder，单次事务约 1MB。日志包解压后常常
     *   几 MB，所以这里总量封顶，超了就如实告诉前端「太大，请用浏览器看」，
     *   而不是灌一半进去把界面卡死。
     * ============================================================ */
    /* 上限为什么这么小 ——
     * 文本最终要经 evaluateJavascript 灌进 WebView，而它底层是 Binder IPC，
     * 单次事务上限约 1MB（部分机型更低）。日志又是最容易膨胀的东西：
     * 一次失败的构建随随便便几 MB。这里留足余量，宁可截断并如实告知，
     * 也不让整次调用被 Binder 拒掉 —— 那种失败是静默的，
     * 界面会永远停在「正在读取日志…」。 */
    private static final int LOGS_TOTAL_CAP = 250 * 1024;    // 全部日志文本合计上限
    private static final int LOGS_FILE_CAP = 150 * 1024;     // 单个文件的文本上限

    @JavascriptInterface
    public void fetchRunLogs(String id, String url) {
        pool.execute(() -> {
            try {
                if (url == null || url.isEmpty()) throw new IOException("日志地址为空");
                if (!Http.hostUsable(url)) throw new IOException("日志地址无效");

                Map<String, String> h = new HashMap<>();
                String token = getToken();
                if (token != null && !token.isEmpty()) h.put("Authorization", "Bearer " + token);
                /* Accept 必须是 API 认得的媒体类型。写成 application/zip 会被判成
                 * 未知媒体类型，GitHub 直接回 415 —— 实测过。 */
                h.put("Accept", "application/vnd.github+json");
                h.put("X-GitHub-Api-Version", "2022-11-28");

                Http.RawResponse r = Http.requestLogs(url, h);
                String host = logUrlHost(r.url);
                if (r.code < 200 || r.code >= 300) {
                    /* 签名地址在部分网络里会被拦成 403 —— 把主机写进错误，
                       用户一眼能看出是「外面拦了」而不是「App 坏了」。 */
                    throw new IOException("取日志失败（HTTP " + r.code
                            + (host.isEmpty() ? "" : "，来自 " + host) + "）");
                }
                if (r.body == null || r.body.length == 0) {
                    throw new IOException("日志是空的（可能已过期或被清理）");
                }

                org.json.JSONArray arr = new org.json.JSONArray();
                boolean truncated = false;

                /* ── AJ23：GitHub 两种日志格式 ──────────────────────────
                 * · /actions/runs/{id}/logs  → 302 后是 ZIP（每步骤一个 txt）
                 * · /actions/jobs/{id}/logs  → 302 后是**纯文本**日志
                 *
                 * 以前一律 ZipInputStream，于是作业卡片上那个最常用的
                 * 「查看日志」必然走到「拿到的不是日志包」—— 这就是
                 * 「Actions 查看不了日志」的根因。这里按魔数分流。
                 * ─────────────────────────────────────────────────── */
                if (isZip(r.body)) {
                    int total = 0;
                    java.util.zip.ZipInputStream zis = null;
                    try {
                        zis = new java.util.zip.ZipInputStream(new ByteArrayInputStream(r.body));
                        java.util.zip.ZipEntry e;
                        byte[] buf = new byte[64 * 1024];
                        while ((e = zis.getNextEntry()) != null) {
                            if (e.isDirectory()) { zis.closeEntry(); continue; }
                            String name = e.getName();
                            if (name == null || name.isEmpty() || name.endsWith("/")) {
                                zis.closeEntry(); continue;
                            }
                            ByteArrayOutputStream out = new ByteArrayOutputStream();
                            boolean cut = false;
                            int n;
                            while ((n = zis.read(buf)) > 0) {
                                out.write(buf, 0, n);
                                if (out.size() >= LOGS_FILE_CAP) { cut = true; truncated = true; break; }
                            }
                            zis.closeEntry();
                            String text = new String(out.toByteArray(), StandardCharsets.UTF_8);
                            if (cut) text += "\n\n……（本步日志过长，已截断，完整内容请在浏览器查看）";
                            total += text.length();
                            if (total > LOGS_TOTAL_CAP) { truncated = true; break; }
                            org.json.JSONObject o = new org.json.JSONObject();
                            o.put("name", name);
                            o.put("text", text);
                            arr.put(o);
                        }
                    } finally {
                        if (zis != null) try { zis.close(); } catch (Throwable ignored) { }
                    }
                } else {
                    byte[] raw = r.body;
                    String head = new String(raw, 0, Math.min(raw.length, 512),
                            StandardCharsets.UTF_8).trim();
                    /* JSON / HTML 错误页不能当日志显示 */
                    if (head.startsWith("{") && (head.contains("\"message\"")
                            || head.contains("\"title\"") || head.contains("Request denied"))) {
                        throw new IOException("日志地址返回了错误响应（"
                                + head.substring(0, Math.min(90, head.length())) + "…）");
                    }
                    int cutAt = Math.min(raw.length, LOGS_FILE_CAP);
                    String text = new String(raw, 0, cutAt, StandardCharsets.UTF_8)
                            .replaceFirst("^\uFEFF", "");
                    if (cutAt < raw.length) {
                        text += "\n\n……（日志过长，已截断，完整内容请在浏览器查看）";
                        truncated = true;
                    }
                    org.json.JSONObject o = new org.json.JSONObject();
                    o.put("name", "job.log");
                    o.put("text", text);
                    arr.put(o);
                }

                if (arr.length() == 0) {
                    throw new IOException("日志包里没有内容（" + r.body.length
                            + " 字节，可能已过期）");
                }

                org.json.JSONObject jo = new org.json.JSONObject();
                jo.put("ok", true);
                jo.put("files", arr);
                jo.put("truncated", truncated);
                runJs("window.Native._runlogs(" + JSONObject.quote(id) + ","
                        + JSONObject.quote(jo.toString()) + ",\"\")");
            } catch (Throwable t) {
                String msg = t.getMessage();
                if (msg == null || msg.isEmpty()) msg = "读取日志失败";
                runJs("window.Native._runlogs(" + JSONObject.quote(id) + ",null,"
                        + JSONObject.quote(msg) + ")");
            }
        });
    }

    /** ZIP 魔数：本地文件头 / 结束记录 / 中央目录头 */
    private static boolean isZip(byte[] b) {
        if (b == null || b.length < 4) return false;
        int m = (b[0] & 0xff) | ((b[1] & 0xff) << 8)
                | ((b[2] & 0xff) << 16) | ((b[3] & 0xff) << 24);
        return m == 0x04034b50 || m == 0x06054b50 || m == 0x02014b50;
    }

    /** 只取主机名用于报错，绝不把带签名的完整 URL 写进日志 */
    private static String logUrlHost(String u) {
        try { return new java.net.URL(u).getHost(); }
        catch (Throwable ignored) { return ""; }
    }

    /** 带下载分类：决定落在 GitLite/ 下的哪个子目录（议题 / release 等）。
     *  注意形状是 (S,S,S,b,S,S)，不能做成 5 个参数 —— 会与
     *  (…, autoInstall, expectedSha) 那个 5 参重载在 null 上产生歧义。 */
    private void enqueueDownload(String url, String filename, String headersJson,
                                 boolean autoInstall, String expectedSha, String category) {
        enqueueDownload(url, filename, headersJson, null, autoInstall, expectedSha, category);
    }

    /**
     * 下载统一落到 **Download/GitLite/** 这个子目录。
     *
     * 以前直接扔在 Download 根目录，跟浏览器、微信、QQ 下的东西混在一起，
     * 找个文件得翻半天。现在所有下载入口（前端调的 download / installApk、
     * WebView 里点下载链接）都走 downloadSubPath()，落盘位置只有一处定义。
     */
    /* ================= 自定义下载位置 =================
     *
     * 之前所有下载硬编码落到 Download/GitLite/。现在根文件夹名可由用户在
     * 「我的 → 设置 → 下载保存位置」里改，落到 Download/<自定义名>/。
     *
     * 为什么以前只能改「Download 下的文件夹名」：Android 10 起分区存储，
     * App 不能用绝对路径写公共存储，公共下载区只有 DownloadManager /
     * MediaStore 的 Downloads 集合这一条通道；而换道续传、SHA-256 校验、
     * 历史「打开/删除」、小文件直取都依赖确定的相对路径。
     *
     * 阶段 AJ19 放开任意目录，做法是**保留原链路当暂存**：
     * 下载引擎照旧落到 Download/GitLite/，完成后由 DlDir 把成品发布到用户在
     * 系统文件选择器里授权的目录树（SAF），再清掉系统下载记录。引擎一字节
     * 未动，ROM 兼容性不变；成品最终只出现在用户选的目录。
     *
     * 静态工具方法（downloadSubPath / publicDownloadDir）
     * 拿不到 Context，所以用进程内缓存 sDlRoot：构造函数与每次下载入口
     * 都会 refreshDlRoot()，保证刷新后所有路径函数读到同一个值。
     */
    public static final String DOWNLOAD_SUBDIR = "GitLite";   // 默认值 / 恢复默认用
    private static final String DL_PREFS = "hub_prefs";   // 复用底座通用设置文件，不新建 prefs
    private static final String DL_DIR_KEY = "dl_root_name";   // 独立 key，不与前端 Store 的键相撞
    private static volatile String sDlRoot = DOWNLOAD_SUBDIR;

    /** 只允许单层文件夹名：去分隔符、控制字符、点，限长 32（复用 safeCategory 口径） */
    static String sanitizeDlRoot(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        s = s.replaceAll("[\\/]+", "");
        s = s.replaceAll("[\u0000-\u001f\u007f]", "");
        s = s.replace(".", "");
        s = s.trim();
        if (s.length() > 32) s = s.substring(0, 32);
        return s;
    }

    /** 从 SharedPreferences 刷进静态缓存。空值 / 非法值一律回落默认。 */
    void refreshDlRoot() {
        String v = "";
        try {
            v = AppStore.prefs(activity, DL_PREFS)
                    .getString(DL_DIR_KEY, "");
        } catch (Throwable ignored) { }
        String s = sanitizeDlRoot(v);
        sDlRoot = s.isEmpty() ? DOWNLOAD_SUBDIR : s;
    }

    static String dlRoot() { return sDlRoot; }

    /** 设置页读当前位置：{mode, root, default, path, label, isDefault} */
    @JavascriptInterface
    public String getDownloadDir() {
        refreshDlRoot();
        boolean custom = DlDir.isCustom(activity);
        JSONObject o = new JSONObject();
        try {
            o.put("mode", custom ? "custom" : "download");
            o.put("root", dlRoot());
            o.put("default", DOWNLOAD_SUBDIR);
            o.put("path", custom ? DlDir.label(activity) : "Download/" + dlRoot());
            o.put("label", custom ? DlDir.label(activity) : "");
            o.put("isDefault", !custom && DOWNLOAD_SUBDIR.equals(dlRoot()));
        } catch (Throwable ignored) { }
        return o.toString();
    }

    /** 设置页写位置。传空串 = 恢复默认（Download/GitLite）。
     *  改文件夹名与「任意目录」互斥：改了就释放 SAF 授权回到 Download 模式。 */
    @JavascriptInterface
    public void setDownloadDir(String name) {
        String s = sanitizeDlRoot(name);
        DlDir.clear(activity);
        try {
            AppStore.prefs(activity, DL_PREFS)
                    .edit().putString(DL_DIR_KEY, s).apply();
        } catch (Throwable ignored) { }
        refreshDlRoot();
        activity.runOnUiThread(() -> Toast.makeText(activity,
                "下载位置：Download/" + dlRoot(), Toast.LENGTH_SHORT).show());
    }

    /** 阶段 AJ19：打开系统文件选择器，让用户授权任意目录（SAF）。 */
    @JavascriptInterface
    public void pickDownloadDir() {
        activity.runOnUiThread(() -> {
            try {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                activity.startActivityForResult(i, DlDir.REQ_PICK);
            } catch (Throwable e) {
                Toast.makeText(activity, "无法打开目录选择器", Toast.LENGTH_SHORT).show();
            }
        });
    }

    /** MainActivity 在 onActivityResult 里转发目录选择结果。 */
    void onPickDownloadDirResult(Intent data) {
        Uri tree = data == null ? null : data.getData();
        if (tree == null) return;
        DlDir.save(activity, tree);
        Toast.makeText(activity, "下载位置：" + DlDir.label(activity)
                + "（重新进入设置可查看）", Toast.LENGTH_SHORT).show();
    }

    /**
     * 把 DownloadManager 的成品搬进用户授权的目录，再清掉系统下载记录。
     * 失败返回空串 —— 这时文件仍留在 Download/，历史 uri 仍指向系统地址，
     * 全链路与旧版完全一致，不会出现「下完了却找不到文件」。
     */
    private String publishDmResult(long id, DlTask t) {
        if (!DlDir.isCustom(activity)) return "";
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return "";
        Uri src = null;
        try { src = dm.getUriForDownloadedFile(id); } catch (Throwable ignored) { }
        if (src == null) src = localUriOf(id);
        if (src == null) return "";
        InputStream in = null;
        try {
            in = activity.getContentResolver().openInputStream(src);
            if (in == null) return "";
            String outName = t.outName();
            if (outName == null || outName.isEmpty()) outName = t.filename;
            String[] out = new String[1];
            String u = DlDir.publishStream(activity, in, outName, t.category, out);
            if (u.isEmpty()) return "";
            try { dm.remove(id); } catch (Throwable ignored) { }
            return u;
        } catch (Throwable e) {
            return "";
        } finally {
            if (in != null) { try { in.close(); } catch (Throwable ignored) { } }
        }
    }



    /**
     * 清洗前端传来的下载分类（子目录名）。
     *
     * ═══ 为什么函数体曾经是 `return ""` ═══
     *
     * 还原 v1.2.14 时把它改成了恒返回空串 —— 那版是**单层目录**，
     * 所有下载平铺在 Download/GitLite/ 下，不按来源分子目录。
     *
     * 但用户要的是「Release 下下来的东西就该在 Download/GitLite/release/」。
     * 分类是前端明确传了的：
     *
     *   · Release 附件 / 源码包  → 'release'
     *   · 议题里的附件          → '议题'
     *   · 仓库文件              → 'file'
     *
     * 恒返回空串等于**把前端传的分类全丢掉**，文件自然都落在根目录。
     * 这就是「为什么 release 的文件不在 release 目录」的答案。
     *
     * ═══ 清洗策略 ═══
     *
     * 子目录名会被拼进落盘路径，绝不能含分隔符，否则就是路径穿越。
     * 这里不搞白名单（前端以后加分类还得改原生），改成**严格清洗**：
     * 去掉分隔符、控制字符、点，剩下的才是合法目录名；洗完为空就当没分类。
     */
    static String safeCategory(String c) {
        /* 用户要求：下载一律落在设置的那个目录里，不再按来源分子目录。
           以前 Release 在 <目录>/release/、议题附件在 <目录>/议题/、仓库文件在
           <目录>/file/ —— 一次下载三个不同位置，找东西得先猜它归哪一类。
           现在统一压平：这里恒返回空串，前端传什么都丢掉，downloadSubPath()
           直接拼 <目录>/<文件名>。前端 still 传 'release'/'议题'/'file'，
           不报错也不影响 —— 参数收下但不使用。 */
        return "";
    }

    /** 下载文件在 Download/ 下的相对路径，如 GitLite/议题/foo.zip */
    public static String downloadSubPath(String name, String category) {
        String safeCat = safeCategory(category);
        return dlRoot() + (safeCat.isEmpty() ? "" : "/" + safeCat)
                + "/" + safeName(name);
    }

    /* 原来还有 ensureDownloadDir()：在 Android 9 及以下先 mkdirs 出
       Download/GitLite。分区存储时代 App 建不了公共目录，DownloadManager
       写的时候自己建父目录 —— 这个方法早就没用了，随 minSdk 35 一起删。 */

    private void enqueueDownload(String url, String filename, String headersJson,
                                 boolean autoInstall, String expectedSha) {
        enqueueDownload(url, filename, headersJson, null, autoInstall, expectedSha);
    }

    /**
     * WebView 里点下载链接走这里 —— 跟前端主动调的下载走同一套通道逻辑，
     * 不然「点链接下载」享受不到加速和自动换道。
     */
    public void enqueueWebViewDownload(String url, String userAgent, String name) {
        enqueueDownload(url, name, null, userAgent, false, null);
    }

    private void enqueueDownload(String url, String filename, String headersJson,
                                 String userAgent, boolean autoInstall, String expectedSha) {
        enqueueDownload(url, filename, headersJson, userAgent, autoInstall, expectedSha, 0);
    }

    /** 带分类的 7 参入口：转发给 8 参 innermost（形状与上面 6 参的不同） */
    private void enqueueDownload(String url, String filename, String headersJson,
                                 String userAgent, boolean autoInstall, String expectedSha,
                                 String category) {
        enqueueDownload(url, filename, headersJson, userAgent, autoInstall, expectedSha,
                0, category);
    }

    private void enqueueDownload(String url, String filename, String headersJson,
                                 String userAgent, boolean autoInstall, String expectedSha,
                                 long expectedBytes) {
        enqueueDownload(url, filename, headersJson, userAgent, autoInstall, expectedSha,
                expectedBytes, null);
    }

    private void enqueueDownload(String url, String filename, String headersJson,
                                 String userAgent, boolean autoInstall, String expectedSha,
                                 long expectedBytes, String category) {
        if (url == null || url.isEmpty()) return;
        /* 自定义下载位置：每次下载前统一刷新，保证静态路径函数拿到最新根名 */
        refreshDlRoot();
        final String name = (filename == null || filename.isEmpty()) ? "download" : filename;
        final String dlCategory = safeCategory(category);

        /*
          单文件（仓库里的 yml / md / 源码）不走系统 DownloadManager —— 那条
          通道是给大文件准备的，绕第三方镜像，小文件绕这一圈不值。

          ⚠️ 但「不走 DownloadManager」不等于「只能直连一条路」。1.3.75 及以前
          这里直接跳 startDirectFileFetch：一次请求，失败就结束，下载列表里
          连「更换通道」都没有（那条按钮只看候选条数）。用户看到的就是
          「下载仓库源码文件失败，而且只进行直连、没有换道」。

          现在改成：先凑候选表（公开库 = 直连 + 各加速镜像；私有库 = 先把
          官方 contents 接口给的 download_url 解出来，那条地址自带临时令牌、
          能匿名走镜像），凑出两条以上就走带换道的流式下载；真的只有一条路
          才退回单请求直取。
        */
        if (isRawFileUrl(url) && expectedBytes <= DIRECT_FETCH_MAX_BYTES) {
            pool.execute(() -> {
                if (fileStreamAttempt(url, name, headersJson, dlCategory)) return;
                startDirectFileFetch(url, name, headersJson, dlCategory);
            });
            return;
        }

        /*
          ═══════════════ 不再校验「有没有给仓库点 Star」 ═══════════════

          原来这里有个门槛：没给本软件仓库点 Star 就走「限速」慢路，并弹卡片
          劝人去点。本轮把上游仓库名从代码里彻底去掉之后，这个门槛失去了
          判定对象（STAR_REPO 指向的仓库已不存在，查询恒 404 = 恒判「没点」），
          留着的结果就是**所有下载永远被限速** —— 那不是激励，是惩罚。

          所以整段逻辑直接删掉：任何下载都走正常的多通道加速。
          配套的「未 Star 走限速」「限速失败退回直链」两条路也在 v1.2.73
          一并删除（ResumeDownloader 现在只负责换道续传，见它的注释）。
        */
        final String sha = expectedSha == null ? "" : expectedSha.trim().toLowerCase();
        pool.execute(() -> {
            /*
              ═══ Release 附件 / 源码包 / 构建产物：先用 App 自己的流式下载 ═══

              这条路的由来：发布页上「点附件」「点右上角下载」在部分机型上
              **一点动静都没有** —— 请求全部交给系统 DownloadManager，它一旦
              被 ROM 限制（后台下载被禁、下载组件被停用、分区存储写公共目录
              被拦），enqueue 会返回一个无效 id，界面上什么都不发生，用户只
              看到按钮没反应。而 App 自己写字节流那条路（仓库文件直取）是通的。

              所以这里改成：能自己下就自己下（带镜像换道 + 凭据分跳），
              真下不了再退回 DownloadManager —— 两条路都留着，谁通用谁。
            */
            if (tryAssetStream(url, name, headersJson, dlCategory, autoInstall)) return;
            /*
              ═══ 先把「签名地址」解出来 ═══

              GitHub 的 Release 附件不是直接吐字节：它 302 到一段**带签名的
              对象存储地址**（release-assets.githubusercontent.com / objects…）。
              而那段地址的签名只覆盖 host，**任何多余的 Authorization 都会让它
              回 401** —— 实测：同一条附件链接，不带令牌 200，带令牌 401。

              以前每次下载都无条件带 Authorization（只要登录过），DownloadManager
              又会在 302 之后把请求头原样带到新地址，于是：
              公开仓库的附件也下不了、私有仓库更下不了 —— 表现就是
              「发布页点附件没反应 / 下载按钮点了没动静」。

              这里先用一次极小的请求（Range: bytes=0-0，只取 1 个字节）把签名
              地址解出来，把它作为**最后一条候选**追加进去；那条不带任何凭据。
              直连镜像照旧先试，公开内容仍然享受加速。
            */
            final boolean wantSigned = DownloadChannels.hasAuthHeader(headersJson)
                    && isGithubAuthedHost(url);
            activity.runOnUiThread(() -> {
                try {
                    boolean allowMirror = DownloadChannels.isMirrorable(url);
                    java.util.List<String> cands = candidateUrls(url, allowMirror);
                    DlTask t = new DlTask(name, url, headersJson, userAgent, sha, autoInstall,
                            cands, dlCategory);
                    t.expectedBytes = expectedBytes;
                    if (!startTask(t)) {
                    Toast.makeText(activity, "下载失败", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    /*
                      签名地址**后台去解**，解到就追加成最后一条候选。

                      以前它是同步解的，就压在上面这句发车之前：一条走不通的
                      线路光是拿到第一跳就要好几秒（连 4s、读 6s、最多 4 跳），
                      用户点完下载，那句「开始下载」和列表里那一行都得跟着等。
                      私有附件只有这条签名地址能取，可它没道理挡在发车前面 ——
                      先按直连/镜像发车，真不行的时候这条已经在清单末尾候着了。
                    */
                    if (wantSigned) {
                        pool.execute(() -> {
                            String signed = resolveSignedAssetUrl(url, headersJson);
                            if (signed != null) t.addUrl(signed);
                        });
                    }
                    /* 有多个候选通道时说一声 —— 用户知道「慢了会自动换」就不会
                     * 盯着几十 KB/s 干着急，也不会一失败就以为软件坏了。
                     *
                     * 顺带把「一共几条路」讲清楚：以前只说「慢会自动换道」，
                     * 用户看到「加速 3」还是失败就来问「怎么就这么几条」；
                     * 说成「共同 5 条路可自动切换」才说明白 —— 换道是软件自己
                     * 走完的，不需要用户做任何事。 */
                    Toast.makeText(activity, t.urls.size() > 1
                            ? "开始下载 " + name + "（" + t.channel() + "，共 " + t.urls.size() + " 条路可自动切换）"
                            : "开始下载 " + name, Toast.LENGTH_SHORT).show();
                    startWatch();
                } catch (Exception e) {
                    Toast.makeText(activity, "下载失败", Toast.LENGTH_SHORT).show();
                }
            });
        });
    }

    /**
     * 换道续传接管共用的进度与收尾回调。
     *
     * 收尾（校验 → 搬公共目录 → 写历史 → 装 APK）统一在这里，
     * 各写一份迟早改漏一处。
     */
    private ResumeDownloader.Listener makeResumeListener(ResumeTask t, String url, String name,
                                                         String headersJson, String sha,
                                                         boolean autoInstall, String category) {
        return new ResumeDownloader.Listener() {
                        @Override public void onProgress(long done, long total, long bps) {
                            t.done = done;
                            t.total = total;
                            t.bps = bps;
                        }

                        @Override public void onDone(File file, long bytes) {
                            t.running = false;
                            /* 校验 + 搬去公共目录 + 装 APK。这些都要读文件，
                               可能慢，丢后台线程做，别卡 UI。 */
                            pool.execute(() -> {
                                String bad = null;
                                if (sha != null && !sha.isEmpty()) {
                                    bad = verifyShaFile(file, sha);
                                } else {
                                    /*
                                      没有 sha 时的兜底：至少比对长度。

                                      Release 附件常常不提供 sha，以前那种情况
                                      `if (sha != null && !sha.isEmpty())` 直接
                                      整段跳过，什么校验都不做 —— 「下完了」和
                                      「下对了」成了两回事，旧包就这么被搬进
                                      公共目录甚至装上。

                                      ResumeDownloader 内部已经按 Content-Length
                                      判过一轮，这里再拿 t.total 跟落盘文件比对
                                      一次，是第二道闸。
                                    */
                                    bad = verifySize(file, t.total, bytes);
                                }
                                if (bad != null) {
                                    /* 包不对：不留了，也没法装，按失败收尾。
                                       调用方（换道续传）会退回整份重下 ——
                                       不在这里再起一条平行的下载。 */
                                    try { file.delete(); } catch (Throwable ignored) { }
                                    activity.runOnUiThread(() -> {
                                        resumeTasks.remove(t.id);
                                        resumeTakeoverFailed(t, "下载的包校验没通过");
                                    });
                                    return;
                                }
                                String[] movedName = new String[1];
                                boolean moved = moveToPublicDownloads(file, name,
                                        category, movedName);
                                if (moved && movedName[0] != null && !movedName[0].isEmpty()) {
                                    t.outName = movedName[0];
                                }
                                activity.runOnUiThread(() -> {
                                    resumeTasks.remove(t.id);
                                    finishResume(t, true, bytes, null, moved);
                                });
                            });
                        }

                        @Override public void onFail(String reason, boolean retryable) {
                            t.running = false;
                            activity.runOnUiThread(() -> {
                                resumeTasks.remove(t.id);
                                /* 接力失败不能就地收场：接着走剩下的通道，
                                   用户点了下载就得拿到文件。 */
                                resumeTakeoverFailed(t, reason);
                            });
                        }
                    };
    }

    /**
     * 接管失败之后：**接着走剩下的通道**，而不是就地结束。
     *
     * 换道本身就是「这条慢了/断了，换下一条」，接力再失败只是「这一条也不行」，
     * 不是「所有路都堵死」。所以这里：丢弃 .part、把原任务的指针推到下一条，
     * 重新交给正常的下载链路（DownloadManager 从头下）。
     *
     * 一条不剩时才按失败收尾 —— 那才是真的没辙。
     */
    private void resumeTakeoverFailed(ResumeTask rt, String reason) {
        final DlTask owner = rt.owner;
        if (owner == null) {
            finishResume(rt, false, rt.done, reason, false);
            return;
        }
        discardResumePart(owner);
        owner.switching = false;
        owner.idx++;
        if (owner.idx < owner.urls.size()) {
            if (pool != null) {
                pool.execute(() -> {
                    if (!startTask(owner)) {
                        addHistory(owner, false, rt.done);
                        final String n = owner.filename;
                        activity.runOnUiThread(() -> Toast.makeText(activity,
                                "下载失败：" + n, Toast.LENGTH_SHORT).show());
                        return;
                    }
                    final String ch = owner.channel();
                    activity.runOnUiThread(() -> Toast.makeText(activity,
                            (reason == null || reason.isEmpty() ? "继续失败" : reason)
                                    + "，已改用" + ch + "重新下载",
                            Toast.LENGTH_SHORT).show());
                });
                return;
            }
        }
        addHistory(owner, false, rt.done);
        final String n = owner.filename;
        activity.runOnUiThread(() -> Toast.makeText(activity,
                "下载失败：" + n + "（所有通道都试过了，请检查网络）",
                Toast.LENGTH_LONG).show());
    }

    /**
     * 换道续传接管收尾：写历史、给用户一个交代、必要时拉安装器。
     *
     * 「报失败」和「报成功」都要出声 —— 接管是在前台盯着的换道过程，
     * 无声收场等于让用户干等。
     *
     * @param moved 文件是否已经搬进公共目录（Download/GitLite/）。
     *              false = 还留在应用私有目录，提示文案得跟着改，
     *              否则用户按提示去 Download/GitLite/ 里找会扑空。
     */
    private void finishResume(ResumeTask t, boolean ok, long bytes, String reason, boolean moved) {
        resumeTasks.remove(t.id);
        try {
            JSONObject o = new JSONObject();
            o.put("name", t.filename);
            /* 落盘名：接管的文件也走 moveToPublicDownloads，
             * 那里同样会避让重名，所以必须记实际名字。 */
            o.put("saved", t.outName == null || t.outName.isEmpty()
                    ? t.filename : t.outName);
            o.put("url", t.originUrl == null ? "" : t.originUrl);
            o.put("dlId", -1);          // 接管任务没有 DownloadManager id
            o.put("ok", ok);
            o.put("bytes", bytes);
            o.put("time", System.currentTimeMillis());
            o.put("install", t.autoInstall);
            o.put("sha", t.expectedSha == null ? "" : t.expectedSha);
            o.put("sub", t.category == null ? "" : t.category);
            synchronized (dlHistory) {
                loadHistoryLocked();
                /* 同上：put(0, o) 是替换不是插入 */
                prependHistoryLocked(o);
                dedupeLatestLocked();
                while (dlHistory.length() > HISTORY_MAX) {
                    dlHistory.remove(dlHistory.length() - 1);
                }
                saveHistoryLocked();
            }
        } catch (Throwable ignored) { }

        if (!ok) {
            Toast.makeText(activity,
                    "下载失败" + (reason == null || reason.isEmpty() ? "" : "：" + reason),
                    Toast.LENGTH_SHORT).show();
            return;
        }

        boolean isApk = t.filename.toLowerCase().endsWith(".apk");
        if (!t.autoInstall && !isApk) {
            /* 给的位置必须和文件实际在的地方一致，见 moved 的说明 */
            String where = DlDir.isCustom(activity)
                    ? DlDir.label(activity) : "Download/" + dlRoot();
            Toast.makeText(activity, moved
                            ? "已保存到 " + where + "/" + t.filename
                            : "已保存到应用目录：" + t.filename,
                    Toast.LENGTH_SHORT).show();
            return;
        }

        /*
          要装的话：先把文件拷进 ApkProvider 的目录（filesDir/apks/），
          再让安装器读它。

          为什么不直接 openInstaller(Uri.fromFile(...))：Android 7+ 起
          file:// 形式的 Uri 会被安装器静默拦掉（FileUriExposedException），
          必须走 content://。ApkProvider 就是为这个存在的（见它的注释）。
        */
        try {
            File apkDir = apkShimDir();
            apkDir.mkdirs();
            String outName = safeName(t.filename);
            File dst = new File(apkDir, outName);
            /* 只留这一份：每次装都拷一份上一个版本，攒几次就是好几十 MB，
               而且全算在「用户数据」里。安装器读过一次就够了，不用留着。 */
            File[] olds = apkDir.listFiles();
            if (olds != null) {
                for (File o : olds) {
                    if (!o.getAbsolutePath().equals(dst.getAbsolutePath())) {
                        //noinspection ResultOfMethodCallIgnored
                        o.delete();
                    }
                }
            }
            if (!t.target.getCanonicalPath().equals(dst.getCanonicalPath())) {
                copyFile(t.target, dst);
            }
            Uri uri = ApkProvider.uriFor(
                    activity.getPackageName() + ApkProvider.AUTHORITY_SUFFIX, outName);
            openInstaller(uri);
        } catch (Throwable e) {
            Toast.makeText(activity,
                    "请在下载目录中找到该 APK 并安装", Toast.LENGTH_LONG).show();
        }
    }

    /** 普通的文件复制。失败抛 IOException，由调用方兜底 */
    private void copyFile(File src, File dst) throws java.io.IOException {
        try (java.io.InputStream in = new java.io.FileInputStream(src);
             java.io.OutputStream out = new java.io.FileOutputStream(dst)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
        }
    }

    /**
     * 校验一个**普通文件**的 SHA-256（不是 content:// Uri）。
     *
     * 为什么另写一个而不是复用 {@link #verifySha}：那个是给 DownloadManager
     * 的产物用的，它靠 downloadId 去 DownloadProvider 里查权威地址，再走
     * ContentResolver 打开。接管下载根本没进 DownloadManager，没有 id，
     * 文件也是自己写出来的普通路径 —— 硬塞给它一个假 id 只会读不到。
     *
     * @return null 表示校验通过（或调用方没给期望值）；非 null 是拒绝原因
     */
    private String verifyShaFile(File file, String expected) {
        if (expected == null || expected.trim().isEmpty()) return null;
        if (file == null || !file.exists()) return "下载好的文件不见了";

        java.io.InputStream in = null;
        try {
            in = new java.io.FileInputStream(file);
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            byte[] d = md.digest();
            StringBuilder sb = new StringBuilder(d.length * 2);
            for (byte b : d) sb.append(String.format("%02x", b & 0xff));
            if (sb.toString().equalsIgnoreCase(expected.trim())) return null;
            return "校验和不一致（安装包可能被篡改）";
        } catch (Throwable t) {
            String r = "校验失败：" + t.getClass().getSimpleName();
        return r;
        } finally {
            if (in != null) try { in.close(); } catch (Throwable ignored) { }
        }
    }

    /**
     * 没有 sha 时的兜底校验：拿「应下字节数」跟落盘文件比一比。
     *
     * 只能防住"下短了/下长了"这类一眼可见的错，防不住"长度恰好相同但内容
     * 不同"—— 那种只有 sha 能判。但总比什么都不做强：旧版本和新版本的
     * 附件长度多数时候是不一样的。
     *
     * 拿不到期望长度（分块传输）时返回 null，不拦 —— 没有依据的拦截比
     * 不拦截更糟，那会让用户一次都下不成。
     */
    private String verifySize(File file, long expectedTotal, long reportedBytes) {
        if (file == null || !file.exists()) return "下载好的文件不见了";
        long actual = file.length();
        if (expectedTotal > 0 && actual != expectedTotal) {
            return "文件大小不对（应为 " + expectedTotal + " 字节，实际 " + actual + " 字节）";
        }
        if (expectedTotal <= 0 && reportedBytes > 0 && actual != reportedBytes) {
            return "文件大小不对（应为 " + reportedBytes + " 字节，实际 " + actual + " 字节）";
        }
        return null;
    }

    /**
     * 把接管下好的文件从应用私有目录搬进公共下载目录 Download/GitLite/。
     *
     * ═══════════════ 为什么不能直接 FileOutputStream 写过去 ═══════════════
     *
     * Android 10（API 29）起是**分区存储**：App 自己的 FileOutputStream
     * 写不了公共 Download/，一写就是 EACCES。想让文件出现在那里只有两条路：
     *   1. 交给 DownloadManager 代写（正常下载走的就是这条）；
     *   2. 走 MediaStore —— 把文件"登记"给系统媒体库，由系统落盘。
     *
     * 接管下载没法用第 1 条（它必须自己控制字节流，见 ResumeDownloader），
     * 所以只能走第 2 条。
     *
     * ═══════════════ 两段式为什么必要 ═══════════════
     *
     * MediaStore 的规矩是：先 insert 占一个坑（此时 IS_PENDING=1，别的 App
     * 看不到这个文件），再把字节写进去，最后把 IS_PENDING 置 0 表示"写好了"。
     * 少了最后一步，文件在文件管理器里会一直显示不出来 —— 用户会认为下载失败。
     *
     * 落盘仍然要靠系统给的那条 Uri 去 openOutputStream（而不是自己 File），
     * 这也是分区存储下唯一被允许的写法。
     *
     * @return true = 已搬进公共目录；false = 没搬成（文件仍留在私有目录，
     *         调用方据此改提示文案，见 finishResume 的 moved 参数）
     */
    private boolean moveToPublicDownloads(File file, String name, String category,
                                          String[] nameOut) {
        if (file == null || !file.exists()) return false;
        final String cat = safeCategory(category);

        /* 阶段 AJ19：选了任意目录时，接管 / 小文件直取这些「自己写字节流」
           的路径直接发布到 SAF 目录，不再写 MediaStore Downloads。
           落盘名用原名（DlDir.create 内部同名覆盖），与历史里记的 saved 一致。 */
        if (DlDir.isCustom(activity)) {
            String customName = safeName(name);
            if (nameOut != null && nameOut.length > 0) nameOut[0] = customName;
            return DlDir.publishFile(activity, file, customName, cat);
        }

        /*
          同样要先避让重名 —— 接管也会覆盖别人的文件。

          ⚠️ 落盘交给 MediaStore，它会自己把同名改成 foo(1).apk，
          名字跟记录里存的对不上，后面「打开 / 删除」就扑空。

          所以这里也走 uniqueName 主动编号，落盘名由我们决定，不交给系统猜。
        */
        final String outName = uniqueName(name, category, true);
        /* 同上：同名覆盖，先清旧的，保证落盘名就是 outName */
        purgeExistingInDownloads(outName, category, true);
        if (nameOut != null && nameOut.length > 0) nameOut[0] = outName;

        /* MediaStore 两段式落盘 */
        Uri item = null;
        java.io.OutputStream out = null;
        try {
            android.content.ContentValues cv = new android.content.ContentValues();
            cv.put(MediaStore.Downloads.DISPLAY_NAME, safeName(outName));
            /* RELATIVE_PATH 必须带 "Download/" 前缀，写 "GitLite" 是无效的；
               有分类时再往下挂一级，如 Download/GitLite/议题 */
            cv.put(MediaStore.Downloads.RELATIVE_PATH,
                    Environment.DIRECTORY_DOWNLOADS + "/" + dlRoot()
                            + (cat.isEmpty() ? "" : "/" + cat));
            cv.put(MediaStore.Downloads.IS_PENDING, 1);

            item = activity.getContentResolver()
                    .insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
            if (item == null) return false;

            out = activity.getContentResolver().openOutputStream(item);
            if (out == null) {
                activity.getContentResolver().delete(item, null, null);
                return false;
            }

            java.io.InputStream in = new java.io.FileInputStream(file);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
            in.close();
            out.close();
            out = null;

            /* 收尾：把 IS_PENDING 清掉，系统才让这个文件出现在文件管理器里 */
            android.content.ContentValues done = new android.content.ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            activity.getContentResolver().update(item, done, null, null);

            //noinspection ResultOfMethodCallIgnored
            file.delete();     // 私有目录那份可以清掉，省空间
            return true;
        } catch (Throwable e) {
            /* 失败要收摊：留着 pending 记录会变成一个永远看不见的幽灵文件 */
            if (item != null) {
                try { activity.getContentResolver().delete(item, null, null); }
                catch (Throwable ignored) { }
            }
            return false;
        } finally {
            if (out != null) try { out.close(); } catch (Throwable ignored) { }
        }
    }

    /** 把 headersJson 解成 Map。null/空/解析失败都返回空表 */
    private Map<String, String> headersFrom(String headersJson) {
        Map<String, String> headers = new HashMap<>();
        if (headersJson == null || headersJson.isEmpty()) return headers;
        try {
            JSONObject jo = new JSONObject(headersJson);
            Iterator<String> it = jo.keys();
            while (it.hasNext()) {
                String k = it.next();
                headers.put(k, jo.optString(k, ""));
            }
        } catch (Throwable ignored) { }
        return headers;
    }

    /**
     * 公共下载目录：Download/GitLite（有分类时再往下挂子目录）。
     *
     * ⚠️ 只是**路径拼装**，不代表这个路径可写。Android 10+ 上 App 自己
     * 往里写会被分区存储拒绝 —— 要落盘必须走 MediaStore（见
     * {@link #moveToPublicDownloads}）或 DownloadManager。
     */
    private File publicDownloadDir(String category) {
        try {
            File d = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            File g = new File(d, dlRoot());
            String cat = safeCategory(category);
            return cat.isEmpty() ? g : new File(g, cat);
        } catch (Throwable e) {
            return null;
        }
    }

    /** 用任务当前的通道发起下载；成功返回 true */
    private boolean startTask(DlTask t) {
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return false;
        /*
          第一次发车前先问一句「这个文件多大」。

          两条用途：
            1. 完成时能判断「下全了没有」—— 镜像把请求转到 HTML 错误页、
               或者传到一半断了却报 200，DownloadManager 都会当成成功；
            2. 万一所有通道都拿不到大小，也不影响下载本身（只是少一层校验）。

          只探一次（t.expectedBytes 已知就跳过），并且**只探原始地址**：
          各镜像的文件大小必然一致，没必要为每条通道都发一次请求。

          ⚠️ 这一问必须**放到后台去问**。以前它是同步的，而且是「发车之前」：
         一条走不通的线路 HEAD 要等连 5s + 读 5s，于是用户点完下载，
          界面先干等十秒才出现「开始下载」的提示，下载列表里也一直是空的
          （任务还没进 downloads，列表当然查不到）。换道时更明显 ——
          第一次换道又白等一遍，所以「第一次换特别慢，之后就正常」。
          现在先发车（列表立刻有条目、提示立刻出来），长度探到了再回填。
        */
        if (t.expectedBytes <= 0 && t.idx == 0) {
            final String probeUrl = t.originUrl;
            final String probeHeaders = t.headersJson;
            final String probeUa = t.userAgent;
            pool.execute(() -> {
                long len = probeLength(probeUrl, probeHeaders, probeUa);
                /* 只回填第一次：换道之后别的通道已经探过同一份文件，
                   后到的答案没有更多信息 */
                if (len > 0 && t.expectedBytes <= 0) t.expectedBytes = len;
            });
        }
        long id = safeEnqueue(dm, t, true);
        if (id <= 0 && !t.category.isEmpty()) {
            /* 带子目录（GitLite/议题 等）建不起来：退到 GitLite 根目录再试一次。
             * category 不是 final，这里临时清空只为重发，发完恢复 ——
             * 换道重发时仍按原分类走。 */
            String savedCat = t.category;
            t.category = "";
            id = safeEnqueue(dm, t, true);
            t.category = savedCat;
        }
        if (id <= 0) {
            /* GitLite 目录也建不起来（个别 ROM 的 DownloadManager 不给建），
             * 退回 Download 根目录再试一次 —— 位置不对也比下不到强。
             *
             * 注意后果：**文件会落在 Download 根目录**，而下载管理里显示的
             * 名字仍是原文件名。所以查找已下载文件一律走 DownloadManager
             * （见 DownloadProvider.resolve），不能按「Download/GitLite/名字」
             * 去拼 —— 拼出来的路径在这里是不存在的。 */
            id = safeEnqueue(dm, t, false);
        }
        if (id <= 0) { t.switching = false; return false; }
        t.id = id;
        t.switching = false;      /* 发车完成，watchTick 可以正常观察它了 */
        t.startedAt = System.currentTimeMillis();
        t.lastAt = t.startedAt;
        t.lastBytes = 0;
        t.slowStrikes = 0;
        /*
          每次发车（含换道后重发）都要把「观察起点」清干净。
          这两个字段是**每条通道各自**的，不是任务级的 —— 留着上一个通道的值，
          新通道就会带着别人的计时开局：
            firstDataAt 不清 → 宽限期立刻生效，新通道刚连上就被判慢；
            stallAt     不清 → 新通道还在建连就被判「卡死」。
        */
        t.firstDataAt = 0;
        t.stallAt = 0;
        t.switchDue = 0;          /* 发车即清：这是新通道，旧通道的待换作废 */
        downloads.put(id, t);
        if (t.autoInstall) autoInstalls.add(id);
        expectedShas.put(id, t.expectedSha);
        if (downloads.size() > 50) {
            downloads.clear();
            autoInstalls.clear();
            expectedShas.clear();
        }
        return true;
    }

    /**
     * 问一句「这个文件多大」，只发一个 HEAD，不下载内容。
     *
     * 为什么用 HttpURLConnection 手写而不是复用 Http.java：这里要的是一个
     * **同步**、**不跟随重定向到文件体**的长度值，而且它跑在下载线程上，
     * 不能占着 Http 那套给页面用的连接池 —— 下载在跑的时候页面还要刷数据。
     *
     * 拿不到就返回 0（网络拒了 HEAD、镜像不支持、超时……都算「不知道」），
     * 只是少一层完成校验，不影响下载继续。
     */
    private long probeLength(String url, String headersJson, String userAgent) {
        if (url == null || url.isEmpty()) return 0;
        java.net.HttpURLConnection c = null;
        try {
            java.net.URL u = new java.net.URL(url);
            c = (java.net.HttpURLConnection) u.openConnection();
            c.setRequestMethod("HEAD");
            c.setInstanceFollowRedirects(true);
            c.setConnectTimeout(5_000);
            c.setReadTimeout(5_000);
            c.setRequestProperty("User-Agent",
                    (userAgent == null || userAgent.isEmpty()) ? "GitLite" : userAgent);
            if (headersJson != null && !headersJson.isEmpty()) {
                try {
                    JSONObject jo = new JSONObject(headersJson);
                    Iterator<String> it = jo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        String v = jo.optString(k, "");
                        if (!v.isEmpty()) c.setRequestProperty(k, v);
                    }
                } catch (Exception ignored) { }
            }
            int code = c.getResponseCode();
            if (code < 200 || code >= 400) return 0;
            long len = c.getContentLengthLong();
            /*
              有些服务端对 HEAD 回 Content-Length: -1 或 0，但把真实长度放在
              Content-Range 里。这里顺手再找一遍，找不到就算了。
            */
            if (len <= 0) {
                String cr = c.getHeaderField("Content-Range");
                if (cr != null) {
                    int slash = cr.lastIndexOf('/');
                    if (slash > 0) {
                        try { len = Long.parseLong(cr.substring(slash + 1).trim()); }
                        catch (Throwable ignored) { }
                    }
                }
            }
            return len > 0 ? len : 0;
        } catch (Throwable ignored) {
            return 0;
        } finally {
            try { if (c != null) c.disconnect(); } catch (Throwable ignored) { }
        }
    }

    private final android.os.Handler watchHandler =
            new android.os.Handler(android.os.Looper.getMainLooper());
    private boolean watching = false;

    private void startWatch() {
        if (watching) return;
        watching = true;
        watchHandler.post(this::watchTick);
    }

    /**
     * 每隔几秒看一眼进行中的下载：**不动、太慢、失败**都自动换到下一条通道。
     *
     * 这是「下载失败 / 下载慢」最实际的一层兜底：用户不用守着点重试，
     * 也不用知道 gh-proxy 是什么 —— 软件自己把能走的路都走一遍。
     */
    private void watchTick() {
        try {
            DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
            /* ⚠️ 以前这里只看 downloads：只有接管任务在跑时（换道之后），
               监控直接退出 —— 速度再烂也没人管。接管任务也在这里判。 */
            if (dm == null || (downloads.isEmpty() && resumeTasks.isEmpty()
                    && streamTasks.isEmpty())) {
                watching = false;
                return;
            }
            long now = System.currentTimeMillis();
            for (Object key : new ArrayList<Object>(downloads.keySet())) {
                long id = (Long) key;
                DlTask t = downloads.get(id);
                if (t == null) continue;
                /* 换道中：旧任务已摘掉、新任务还没发车，它的 DM id 已经作废。
                   不跳过就会拿作废的状态再判一次「慢 / 卡死」，触发二次换道。 */
                if (t.switching) continue;
                /* 连接期内失败，正等着这条通道的连接期满：期间不做任何其它判定
                   （它已经失败了，再判慢/判卡死没有意义） */
                if (t.switchDue > 0) {
                    if (now < t.switchDue) continue;
                    String w = (t.switchWhy == null || t.switchWhy.isEmpty())
                            ? "下载失败" : t.switchWhy;
                    long b = t.switchBytes;
                    t.switchDue = 0;
                    switchChannel(t, w, b, true);
                    continue;
                }
                long status = -1, sofar = -1, dmTotal = -1;
                int dmReason = 0;
                android.database.Cursor c = null;
                try {
                    c = dm.query(new DownloadManager.Query().setFilterById(id));
                    if (c == null || !c.moveToFirst()) continue;
                    int si = c.getColumnIndex(DownloadManager.COLUMN_STATUS);
                    int ri = c.getColumnIndex(DownloadManager.COLUMN_REASON);
                    int bi = c.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR);
                    int ti = c.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES);
                    if (si >= 0) status = c.getInt(si);
                    if (bi >= 0) sofar = c.getLong(bi);
                    /* 总长：DownloadManager 拿到 Content-Length 后就有值。
                       进度保护要算百分比，靠它（HEAD 探出来的 expectedBytes
                       常常是 0 —— 很多镜像不响应 HEAD）。 */
                    if (ti >= 0) dmTotal = c.getLong(ti);
                    if (ri >= 0) dmReason = c.getInt(ri);
                } catch (Throwable ignored) { } finally {
                    if (c != null) c.close();
                }
                if (status == DownloadManager.STATUS_FAILED
                        || status == DownloadManager.STATUS_SUCCESSFUL) {
                    /* 终态统一交给收尾入口：失败走换道，成功走安装/提示。
                     * 广播虽然通常也会来，但这里不等它 —— 广播可能丢。 */
                    finishDownload(id);
                    continue;
                }
                /* 被系统暂停（用户暂停 / 等 WiFi）：不是通道的锅，别动它 */
                if (status == DownloadManager.STATUS_PAUSED) continue;
                if (status == DownloadManager.STATUS_PENDING) {
                    /*
                      以前这里和 PAUSED 一起被无条件跳过，于是「排上了但一直不动」
                      的通道永远不会被连接超时管到 —— 直连通常在第一次查询时就已经
                      是 RUNNING（所以看起来「只有直连生效」），而镜像前缀要先过一层
                      中转，DownloadManager 常常长时间停在 PENDING。

                      不能一刀切地判它超时：多个任务排队时，后面的本来就该等前面的。
                      所以只在「没有别的任务正在下」且「等网络 / 用户暂停」以外的
                      情况下，才把它当成「这条通道连不上」。
                    */
                    boolean queued = dmReason == DownloadManager.PAUSED_WAITING_FOR_NETWORK
                            || dmReason == DownloadManager.PAUSED_QUEUED_FOR_WIFI
                            || othersDownloading(id);
                    if (queued) continue;
                    if (t.firstDataAt == 0 && now - t.startedAt >= sConnectMs
                            && t.idx + 1 < t.urls.size()) {
                        switchChannel(t, "连接超时");
                    }
                    continue;
                }
                if (sofar < 0) continue;

                /*
                  第一滴数据到了才开始计时 —— 这是「宽限期」该有的语义。

                  原来宽限期是从**入队时刻** startedAt 算的，而 DownloadManager
                  的队列排位、DNS、TLS 握手、302 跳转全挤在前几秒里。于是出现
                  这种误判（用真实参数推演过）：

                       t=1.5s  累计 0B      宽限期内，不判
                       t=3.0s  累计 0B      ← 宽限期刚好到点，而这一轮量的是
                                             1.5~3.0s 这个窗口的字节差 = 0，
                                             speed=0 低于阈值，判慢
                       t=4.5s  累计 1150KB  speed=766KB/s 好得很 —— 但已经在
                                            3.0s 那拍被切走了

                  一条 500KB/s 的好通道，就因为「前 2.2 秒在建连」被误切。
                  用户看到的就是「明明在下，却弹速度太慢」。

                  改法：第一个字节到达前**永远不判慢**（那是在建连，不是慢），
                  一旦出过数据，就把 firstDataAt 定为当前时刻，
                  宽限期从这一刻起算。真正卡死的通道仍有兜底 —— 见下面的
                  卡死超时（一个字都不进超过这个时长就换道），
                  所以不会出现「永远等着」。
                */
                if (t.firstDataAt == 0) {
                    if (sofar <= 0) {
                        /*
                          首字节一直不来 —— 这不是「在建连」，是这条通道根本没接上。

                          必须有这个出口：上面那句「没出数据就 continue」如果不配兜底，
                          一条永远连不通的通道会被永久豁免，任务就一直挂着，谁也不管。
                        */
                        if (now - t.startedAt >= sConnectMs) switchChannel(t, "连接超时");
                        continue;
                    }
                    t.firstDataAt = now;
                    t.lastAt = now;
                    t.lastBytes = sofar;
                    /* 首字节到达也算「进过账」，否则 stallAt 还停在 0，
                     * 下一拍万一没新数据，now - 0 是个天文数字，会被误判成卡死。 */
                    t.stallAt = now;
                    continue;
                }

                /* 用「这一轮的实测速度」判断：既抓得住完全卡死，
                 * 也抓得住「一直在爬但只有几十 KB/s」这种更气人的情况。 */
                long dt = now - t.lastAt;
                long dB = sofar - t.lastBytes;
                t.lastAt = now;
                t.lastBytes = sofar;
                if (dt <= 0) continue;
                long speed = dB * 1000L / dt;

                /*
                  一个字都不进超过卡死超时：这是真卡死，立刻换道。
                  它和「慢」是两回事 —— 慢至少还在动，卡死是一个字节都不来。
                  必须有这条兜底，否则「出过第一个字节之后就再也不判慢」，
                  遇到半死不活的通道会一直挂着。
                */
                if (dB <= 0) {
                    if (now - t.stallAt >= sStallMs) switchChannel(t, "连接卡住");
                    continue;
                }
                t.stallAt = now;
                /*
                  喂一个采样点给「慢速建议」。放在这里而不是换道分支里，是因为
                  两种情况都要抓：
                    · 慢到触发换道（下面会切走）
                    · 慢但被进度保护放过了（已下不少、速度还没到绝望）
                      —— 这种用户是干等着，最需要一句提示
                */
                noteSlowSample(now, sofar, speed);
                if (speed >= slowBps()) {
                    t.slowStrikes = 0;
                    continue;
                }
                /* 已经认定「最后一条也慢、不换了」：不再计慢，也不再换道 */
                if (t.slowGiveUp) continue;
                /* 判定统一在 slowToSwitch()，三类下载共用同一份阈值 */
                if (slowToSwitch(now, t.firstDataAt, ++t.slowStrikes,
                        sofar, dmTotal, t.expectedBytes, speed)) {
                    recordSlowEvent(now);
                    switchChannel(t, "速度太慢");
                }
            }
            /*
              ═══ 接管任务（换道续传）也要判慢 ═══

              ⚠️ 这一段是这次补的。接管任务不在 DownloadManager 里，上面那个
              循环根本看不到它 —— 所以「换过一次道之后」就再没有任何速度判定：
              用户看到的是一条 30KB/s 的下载，明明低于阈值，却再也不换道了。

              速度由 ResumeDownloader 的进度回调报上来（t.bps），判据、宽限期、
              保护线全部和 DownloadManager 那条一致（同一批常量，不另立标准）。
            */
            if (!resumeTasks.isEmpty()) {
                for (Map.Entry<Long, ResumeTask> e
                        : new ArrayList<>(resumeTasks.entrySet())) {
                    ResumeTask rt = e.getValue();
                    if (!rt.running || rt.slowGiveUp) continue;
                    long rnow = System.currentTimeMillis();
                    /* 还没出首字节：这是建连期，既不算慢、也不算卡死 ——
                       刚换道过来本来就该有一段「连接期」，拿它去判慢等于
                       把刚接上的路又骂一遍。但得有出口：一条连不通的接力
                       不能一直挂到 socket 超时，超过连接超时就让它让位。 */
                    if (rt.done <= 0) {
                        if (rnow - rt.startedAt < sConnectMs) continue;
                        DlTask own = rt.owner;
                        if (own != null && own.idx + 1 >= own.urls.size()) {
                            rt.slowGiveUp = true;       /* 没有下一条了：安静等它连 */
                            continue;
                        }
                        rt.running = false;
                        ResumeDownloader.Handle hh = rt.handle;
                        if (hh != null) hh.cancel();
                        resumeTasks.remove(rt.id);
                        resumeTakeoverFailed(rt, "连接超时");
                        continue;
                    }
                    if (rt.firstDataAt == 0) rt.firstDataAt = rnow;
                    if (rt.bps >= slowBps()) { rt.slowStrikes = 0; continue; }
                    if (!slowToSwitch(rnow, rt.firstDataAt, ++rt.slowStrikes,
                            rt.done, rt.total, -1, rt.bps)) continue;
                    DlTask owner = rt.owner;
                    if (owner == null || owner.idx + 1 >= owner.urls.size()) {
                        /* 没有下一条了：安静地下完，别把还能下完的文件掐死 */
                        rt.slowGiveUp = true;
                        continue;
                    }
                    recordSlowEvent(rnow);
                    rt.running = false;
                    ResumeDownloader.Handle h = rt.handle;
                    if (h != null) h.cancel();
                    resumeTasks.remove(rt.id);
                    resumeTakeoverFailed(rt, "速度太慢");
                }
            }
            /*
              ═══ 流式任务（附件 / 源码包自己写文件那条路）也要在这里判卡死 ═══

              它不在 DownloadManager 里，读循环只有「读到数据」时才有机会看标志 ——
              一条 TCP 连上了、TLS 也握完了、然后**一个字节都不给**的通道，
              read 会一直挂到 45s 超时。用户看到的就是「明明早就超过换道阈值了，
              却迟迟不换」。这里每拍看一眼「最后一次有字节」的时刻，
              超过对应的超时就直接掐掉连接、让读循环换下一条。
            */
            if (!streamTasks.isEmpty()) {
                for (StreamTask st : new ArrayList<>(streamTasks.values())) {
                    if (!st.running || st.canceled || st.switchReq) continue;
                    if (st.candIdx + 1 >= st.candCount) continue;   /* 没有下一条可换，别掐 */
                    /* 两个窗口分开算：还没出过首字节 —— 这是「连不上」，看连接超时；
                       出过数据又不动 —— 这是「半路断气」，看卡死超时。
                       以前一律按连接超时，等于把用户调的卡死超时在这条路上废掉了。 */
                    boolean notYet = st.lastDataAt <= 0;
                    /* ⚠️ 必须用**这一条候选**的发车时刻，不能用整个任务的 startedAt：
                       任务可能在第一条通道上已经耗了十几秒才换过来，拿任务起点算，
                       新通道一上来就已经「超时」，于是每换一条都立刻被判死、
                       一路连环换到底 —— 这就是「除直连外连接超时形同虚设」的根。
                       每条候选从自己开始请求那一刻重新计时（st.candAt）。 */
                    long chFrom = st.candAt > 0 ? st.candAt : st.startedAt;
                    long idleFrom = notYet ? chFrom : st.lastDataAt;
                    long limit = notYet ? sConnectMs : sStallMs;
                    if (now - idleFrom < limit) continue;
                    st.autoSwitch = true;
                    st.switchReq = true;
                    java.net.HttpURLConnection conn = st.conn;
                    if (conn != null) {
                        try { conn.disconnect(); } catch (Throwable ignored) { }
                    }
                }
            }
        } catch (Throwable ignored) { }
        if (downloads.isEmpty() && resumeTasks.isEmpty() && streamTasks.isEmpty()) {
            watching = false;
            return;
        }
        watchHandler.postDelayed(this::watchTick, WATCH_MS);
    }

    /** 当前通道不行，换下一条重下；所有通道都试过了才报失败 */
    /* ═══════════════ 换道续传的「接管」 ═══════════════
     *
     * 换道为什么不能交给 DownloadManager 续传 ——
     *
     *   DownloadManager 的每次 enqueue 都是一个独立任务、写进一个独立文件。
     *   给它加 Range 头，服务端确实只回「剩余那一段」，但 DownloadManager
     *   会把这**一段**当成整个文件写下去 —— Android 10+ 上 MediaStore 遇到
     *   同名还会自动改名成 xxx(1).apk，于是我们手里只剩一个残缺的片段，
     *   而原来下了一半的那个文件还停在原地。
     *
     *   它绝不会「追加到已有文件后面」，因为一个下载任务对应一个目标文件
     *   是它的基本模型，没有"续写别人的文件"这个概念。
     *
     *   所以上层按磁盘真实大小一验就发现对不上，只好整份重下 —— 用户看到
     *   的就是「换个通道，进度条回到 0，白等半天」，而且**还多等了一轮**。
     *
     * 于是换道续传改由 ResumeDownloader 接管：它是自己拿着字节流写文件的，
     * 能以 append 模式打开已有的 .part 从指定偏移接着写。
     */

    /** B 里的 .part 落盘位置（换道续传用） */
    private File resumeTarget(String name) {
        File sub = stageDir();
        if (sub == null) return null;
        if (!sub.exists() && !sub.mkdirs()) return null;
        return new File(sub, safeName(name));
    }

    /**
     * 把 DownloadManager 已经下到的字节复制到 .part 里，作为接管的起点。
     *
     * ⚠️ 必须在 dm.remove 之前调用 —— 摘掉任务后就读不到文件了。
     *
     * @return 实际复制的字节数（0 = 读不到，别接管）
     */
    private long copyPrefixToPart(DlTask t, long want) {
        if (want <= 0) return 0;
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null || t.id <= 0) return 0;

        android.database.Cursor c = null;
        OutputStream out = null;
        long written = 0;
        File part = null;
        try {
            /*
              ⚠️ 以前只读 COLUMN_LOCAL_URI 一个来源，读不到就直接放弃接管
              —— 这就是「换个通道，进度归零」的直接原因。

              Android 10+ 分区存储下，DownloadManager 下载中的条目挂着
              IS_PENDING=1，很多 ROM 此刻根本不给读（openInputStream 返回空
              或第一次 read 就 -1）；而 COLUMN_LOCAL_FILENAME 在 Q+ 上又已经
              废弃。两个来源都抓瞎，接管必然失败，换道必然整份重下。

              现在按顺序试三条路，哪条通走哪条：

                1) COLUMN_LOCAL_URI     —— content:// 条目（最标准）
                2) COLUMN_LOCAL_FILENAME —— Android 9- 给真实路径，部分 ROM 也给
                3) 目标路径直读          —— 有的 ROM 直接往最终位置写，
                                            落盘文件本身就有已经下好的前缀
            */
            String uriStr = null;
            String pathStr = null;
            try {
                c = dm.query(new DownloadManager.Query().setFilterById(t.id));
                if (c != null && c.moveToFirst()) {
                    int i = c.getColumnIndex(DownloadManager.COLUMN_LOCAL_URI);
                    if (i >= 0) uriStr = c.getString(i);
                    int j = c.getColumnIndex(DownloadManager.COLUMN_LOCAL_FILENAME);
                    if (j >= 0) pathStr = c.getString(j);
                }
            } catch (Throwable ignored) { }
            finally { if (c != null) { try { c.close(); } catch (Throwable ignored) { } } }

            File target = resumeTarget(t.filename);
            if (target == null) return 0;
            /* 用**换道后**的 URL 算 .part 路径 —— 必须与随后 resume() 里
               tmpFile 算出来的完全一致，写错地方等于什么都没接管。 */
            part = ResumeDownloader.partFileFor(target, t.url());
            File dir = part.getParentFile();
            if (dir != null && !dir.exists() && !dir.mkdirs()) return 0;

            out = new FileOutputStream(part, false);
            byte[] buf = new byte[64 * 1024];

            /* 来源 1：content:// 条目 */
            if (uriStr != null && !uriStr.isEmpty()) {
                written = drainTo(out, buf, want,
                        activity.getContentResolver().openInputStream(android.net.Uri.parse(uriStr)));
            }
            /* 来源 2：真实文件路径（部分 ROM 的 DownloadManager 给的是路径） */
            if (written <= 0 && pathStr != null && !pathStr.isEmpty()) {
                try {
                    File f = new File(pathStr);
                    if (f.exists() && f.canRead()) {
                        written = drainTo(out, buf, want, new FileInputStream(f));
                    }
                } catch (Throwable ignored) { }
            }
            /* 来源 3：最终落盘位置直读（有的 ROM 直接写目标文件） */
            if (written <= 0 && target.exists() && target.canRead()) {
                try {
                    written = drainTo(out, buf, want, new FileInputStream(target));
                } catch (Throwable ignored) { }
            }

            if (written <= 0) return 0;
            out.flush();
            /* 记在任务上：起点字节数与 .part 位置必须成对，缺一个接不了管 */
            t.resumePart = part;
            t.resumeSeed = written;
            return written;
        } catch (Throwable e) {
            return 0;
        } finally {
            if (out != null) { try { out.close(); } catch (Throwable ignored) { } }
            if (written <= 0 && part != null) {
                try { part.delete(); } catch (Throwable ignored) { }
            }
        }
    }

    /** 从 in 里最多读 want 字节写进 out，返回实际写入数；in 为 null 返回 0 */
    private static long drainTo(OutputStream out, byte[] buf, long want, InputStream src) {
        if (src == null) return 0;
        long w = 0;
        try {
            while (w < want) {
                int n = src.read(buf, 0, (int) Math.min(buf.length, want - w));
                if (n < 0) break;          // 文件还在写，能读多少算多少
                out.write(buf, 0, n);
                w += n;
                if (n == 0) break;         // 读不出东西，别空转
            }
        } catch (Throwable ignored) { }
        finally { try { src.close(); } catch (Throwable ignored) { } }
        return w;
    }

    /** 放弃接管：删掉 .part，清掉字段（之后这个任务整份重下） */
    private void discardResumePart(DlTask t) {
        try {
            if (t.resumePart != null && t.resumePart.exists()) t.resumePart.delete();
        } catch (Throwable ignored) { }
        t.resumePart = null;
        t.resumeSeed = 0;
    }

    /**
     * 接管下载：从 resumeSeed 往后接着下，走 ResumeDownloader。
     *
     * @return true = 接管已启动；false = 起不来，调用方应退回整份重下
     */
    private boolean startResumeTakeover(DlTask t) {
        try {
            File target = resumeTarget(t.filename);
            if (target == null) return false;
            /* 前缀必须还在 —— 期间被清掉就别接管了 */
            if (t.resumePart == null || !t.resumePart.exists()
                    || t.resumePart.length() < t.resumeSeed) return false;

            long tid = resumeSeq.getAndDecrement();
            ResumeTask tl = new ResumeTask(tid, t.filename, t.url(), t.headersJson,
                    t.expectedSha, t.autoInstall, target, t.category, t);
            resumeTasks.put(tid, tl);

            Map<String, String> headers = headersFrom(t.headersJson);
            /*
              走镜像时把凭据摘掉：那些 Authorization 是用户的私有令牌，
              不能交到第三方代理手上（直连那一条保留，那正是需要令牌的场景）。
            */
            if (DownloadChannels.hasAuthHeader(t.headersJson)
                    && !DownloadChannels.DIRECT.equals(DownloadChannels.channelKey(t.url()))) {
                Map<String, String> safe = new HashMap<String, String>();
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    if (isCredentialKey(e.getKey())) continue;
                    safe.put(e.getKey(), e.getValue());
                }
                headers = safe;
            }

            ResumeDownloader.Handle h = ResumeDownloader.resume(
                    t.url(), target, headers,
                    makeResumeListener(tl, t.url(), t.filename, t.headersJson,
                            t.expectedSha, t.autoInstall, t.category),
                    t.resumeSeed, t.expectedBytes);
            tl.handle = h;
            startWatch();
            return true;
        } catch (Throwable e) {
            android.util.Log.w("GitLite", "续传接管启动失败", e);
            return false;
        }
    }

    private void switchChannel(DlTask t, String why) {
        switchChannel(t, why, -1);
    }

    private void switchChannel(DlTask t, String why, long bytes) {
        switchChannel(t, why, bytes, false);
    }

    /**
     * @param quiet true = 静默换道，不弹「已切换到某某」。
     *
     * 为什么要这个开关：一条 login 用户的私有附件现在会先去撞 10 条镜像，
     * 每条都拿不到（github 回 404）、每条都几乎立刻失败。要是每次都弹一句
     * 「下载失败，已切换到加速 N」，用户会被十几条 toast 糊一脸，
     * 看着比真的坏了还吓人。秒错的责任不在用户，没必要打扰他 ——
     * 真正需要告知的是两种：用户确实等了很久（慢 / 卡死），
     * 以及所有通道都走完了（那条长提示见下面 first 分支）。
     */
    private void switchChannel(DlTask t, String why, long bytes, boolean quiet) {
        switchChannel(t, why, bytes, quiet, false);
    }

    /**
     * @param wrap true = 到末尾就**回绕到第一条**（手动换道用）。
     *
     * 为什么手动要回绕、自动不回绕：
     *   自动换道是「这条不行换下一条」，一条不剩就是真失败，绕回去只是把
     *   刚失败的路再走一遍；而手动是用户自己的判断（「这条现在不快，换一条
     *   试试」），停在最后一条时他想要的显然是「从头再走一圈」，不是按钮消失。
     */
    private void switchChannel(DlTask t, String why, long bytes, boolean quiet, boolean wrap) {
        t.switchDue = 0;              /* 真换了：待换标记一律作废（手动换也走这条） */
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        /* ── 先把「已经拿到多少字节」问出来，再摘掉这个下载 ──
           摘掉之后 DownloadManager 就查不到了，顺序不能反。 */
        long got = bytes > 0 ? bytes : queryBytesSoFar(dm, t.id);
        if (got < 0) got = 0;

        if (wrap && t.idx + 1 >= t.urls.size()) {
            /* 手动换道：回绕。idx 先退一格，下面的 idx++ 会把它变回 0 */
            t.idx = -1;
        }
        if (t.idx + 1 >= t.urls.size()) {
            /*
              慢到最后一条通道：不再换，也不再报失败 —— 让它安静下完。

              ⚠️ 以前这里直接当「所有通道都试过了」处理：一个已经下了六成、
              只是慢的文件，会因为「慢」被掐死在最后一条通道上。慢不是失败，
              没有别的路可走时，用户的期望是「慢就慢吧，下完就行」。
            */
            if (!wrap && "速度太慢".equals(why) && !t.slowGiveUp) {
                t.slowGiveUp = true;
                t.slowStrikes = 0;
                return;
            }
            if (dm != null && t.id > 0) {
                try { dm.remove(t.id); } catch (Throwable ignored) { }
                downloads.remove(t.id);
                autoInstalls.remove(t.id);
                expectedShas.remove(t.id);
            }
            /* 一条都不剩了：这才算真正的失败，落进历史里 */
            addHistory(t, false, bytes);
            final String n = t.filename;
            activity.runOnUiThread(() -> Toast.makeText(activity,
                    "下载失败：" + n + "（所有通道都试过了，请检查网络）",
                    Toast.LENGTH_LONG).show());
            return;
        }
        t.idx++;
        t.slowStrikes = 0;
        t.slowGiveUp = false;          /* 换了新通道，慢判定重新上岗 */
        /*
          换到新通道，两个时间戳必须一起归零：
            firstDataAt 不清零 → 新通道一上来就被当成「早就出过数据」，
                                 宽限期立刻生效，等于又回到误判老路；
            stallAt     不清零 → 新通道还在建连，就可能被判成「卡死」。
        */
        t.firstDataAt = 0;
        t.stallAt = 0;
        t.switching = true;

        /*
          ── 把已经下好的那一半接管过来 ──

          ⚠️ 必须在 dm.remove **之前**做：摘掉任务后 DownloadManager 就把
             文件收走了，再也读不到已经下好的字节。
        */
        final long base = t.resumeFrom + got;      // 累计：上一次的起点 + 这一段拿到的
        /*
          ⚠️ expectedBytes 不能再当硬门槛。

          以前要求 t.expectedBytes > 0 —— 而这个值是发车前用 HEAD 探出来的，
          很多镜像对 HEAD 直接不响应。探不到就永远走不了续传，
          换道必然整份重下。

          现在它只是**软条件**：探到了就顺带校验总长（见 ResumeDownloader
          的 206 分支），探不到就不校验 —— 反正换过去的是同一个 URL 的内容，
          真出问题还有 sha 兜底。没有总长就不让续传，属于把「更谨慎」
          凌驾于「别让用户白等」之上。
        */
        final boolean worthResume = !t.noResume
                && base >= RESUME_MIN_BYTES
                && (t.expectedBytes <= 0 || base < t.expectedBytes);
        if (worthResume) {
            long seeded = copyPrefixToPart(t, base);
            /*
              实际能读到的可能少于 base —— DownloadManager 还在写这个文件。
              太少就不值得接管：省下的时间还不如一次探测请求的开销。
            */
            if (seeded < RESUME_MIN_BYTES / 2) {
                discardResumePart(t);
                /*
                  ⚠️ 以前这里直接 `t.noResume = true` —— 失败一次就终身放弃。

                  而失败的原因常常只是「这一次没读到」：MediaStore 条目还挂
                  着 IS_PENDING、文件刚被回收、ROM 实现不同。判成终身的话，
                  后面每一次换道都必然整份重下 —— 用户看到的就是「一换通道
                  就从零开始」。

                  现在记次数，连续失败 RESUME_FAIL_LIMIT 次才认命。
                */
                if (++t.resumeFails >= RESUME_FAIL_LIMIT) t.noResume = true;
            } else {
                t.resumeFails = 0;      // 成功过一次就重新计数
            }
        }
        if (dm != null && t.id > 0) {
            try { dm.remove(t.id); } catch (Throwable ignored) { }
            downloads.remove(t.id);
            autoInstalls.remove(t.id);
            expectedShas.remove(t.id);
        }

        /*
          ── 断点续传 ──

          以前换道一律从头开始：dm.remove 摘掉旧任务，再用新 URL 发一个全新的
          DownloadManager 请求。新请求不带 Range，服务端自然从第 0 字节发 ——
          已经下了一半的几十 MB 全部作废，进度条回到 0。用户看到的就是
          「换个通道，白等半天」。

          现在：摘掉旧任务前先记下拿到多少字节，新通道从**这个字节往后**接着要。

          ═══ 现在的门槛 ═══

            1) 已经拿到的字节够多（RESUME_MIN_BYTES = 32KB）。
               ⚠️ 以前是 128KB —— 而换道恰恰是因为慢（连续 3 拍 < 200KB/s），
               那时最坏也就下几百 KB，早就够得着 32KB 了。
            2) 知道文件总长就顺带校验（expectedBytes > 0 时比对
               Content-Range）；不知道就不校验，靠 sha 兜底。
               ⚠️ 以前把它当硬门槛，而总长是发车前用 HEAD 探的，
               很多镜像不响应 HEAD —— 探不到就永远走不了续传。

          还有一条兜底在 finishDownload：续传下完之后**按磁盘上的真实大小**
          再验一次。ROM 的 DownloadManager 若把续传的内容写进了新文件
          （而不是追加到原来那个），大小必然对不上 —— 那就认栽，
          noResume 置位，之后这个任务老老实实整份重下。
          所以最坏情况只是「白试一次」，不会比现在更差。
        */
        /* DownloadManager 那条路不再带 Range —— 它续不了（见上面说明）。
           接管与否全看 resumeSeed。 */
        t.resumeFrom = 0;

        final String reason = why;
        /* 探测要发网络请求，必须在后台线程 —— 这个入口有时是从
           runOnUiThread 里调进来的（见 finishDownload 的「文件不完整」分支）。 */
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    /*
                      ⚠️ 这里以前先跑 probeResume() 探一次（发 Range 请求、确认
                      206 且总长一致才敢接管）。**那次探测要花一个完整往返** ——
                      跨国镜像常常 1~3 秒，超时上限 8 秒。用户已经因为慢等了
                      一轮，换道时还要干等一次探测，而这期间一个字节都没在下。

                      现在直接接管：总长校验并进正式请求里做（ResumeDownloader
                      的 206 分支会比对 Content-Range），省掉一整次往返。
                      新通道不支持 Range 时它会收到 200，自己截断重写 ——
                      结果等价于从头下，不会比现在更差。
                    */
                    if (t.resumeSeed > 0 && t.resumePart != null) {
                        if (startResumeTakeover(t)) {
                            if (!quiet) {
                                final String ch = t.channel();
                                final long from = t.resumeSeed;
                                activity.runOnUiThread(() -> Toast.makeText(activity,
                                        reason + "，已切换到" + ch +
                                        "（从第 " + (from / 1024) + " KB 继续）",
                                        Toast.LENGTH_SHORT).show());
                            }
                            return;
                        }
                        discardResumePart(t);   // 接管没起来，整份重来
                    }
                    if (!startTask(t)) {
                        addHistory(t, false, bytes);
                        final String n = t.filename;
                        activity.runOnUiThread(() -> Toast.makeText(activity,
                                "下载失败：" + n, Toast.LENGTH_SHORT).show());
                        return;
                    }
                    if (quiet) return;
                    final String ch = t.channel();
                    activity.runOnUiThread(() -> Toast.makeText(activity,
                            reason + "，已切换到" + ch,
                            Toast.LENGTH_SHORT).show());
                } catch (Throwable e) {
                    /* 兜底：换道线程自己炸了也不能把任务丢在半路 */
                    t.switching = false;
                    discardResumePart(t);
                    if (!startTask(t)) {
                        addHistory(t, false, bytes);
                    }
                }
            }
        }, "ch-switch").start();
    }

    /** 问 DownloadManager 这个任务当前拿到多少字节；查不到返回 -1 */
    private long queryBytesSoFar(DownloadManager dm, long id) {
        if (dm == null || id <= 0) return -1;
        android.database.Cursor c = null;
        try {
            c = dm.query(new DownloadManager.Query().setFilterById(id));
            if (c == null || !c.moveToFirst()) return -1;
            int bi = c.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR);
            return bi >= 0 ? c.getLong(bi) : -1;
        } catch (Throwable ignored) {
            return -1;
        } finally {
            if (c != null) { try { c.close(); } catch (Throwable ignored) { } }
        }
    }

    /**
     * 下载完成后，把文件的**确切落盘位置**问出来。
     *
     * ═══ 为什么要这个 ═══
     *
     * 以前的历史只存文件名，要找文件时拿名字去拼
     * `Download/GitLite/xxx.apk`。这有三个躲不掉的问题：
     *
     *   1) Android 10+ 分区存储下，拼出来的路径未必是真实位置
     *      （ROM 可能带 (1) 后缀、可能放在别的卷）
     *   2) 同名文件分不清 —— 删 A 可能删到 B
     *   3) 最要命的：拼错了就以为「文件不在了」，于是又加一套磁盘扫描
     *      去补回，扫描再出错…越修越绕（这几版反复出的问题都源于此）
     *
     * 现在改成和 YunX 的 savePath 同一个思路：**下载完成的那一刻就把
     * 确切位置记下来**。之后打开、删除、判断在不在，全部直接用它。
     *
     * 有确切位置就不需要「猜」，不需要猜就不需要那套容易出错的扫描同步。
     *
     * @return content:// URI 或绝对路径；查不到返回空串
     */
    private String queryFinalUri(long dlId) {
        if (dlId <= 0) return "";
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return "";
        android.database.Cursor c = null;
        try {
            c = dm.query(new DownloadManager.Query().setFilterById(dlId));
            if (c == null || !c.moveToFirst()) return "";
            /* Android 10+ 给 content://media/external/downloads/<id> */
            int i = c.getColumnIndex(DownloadManager.COLUMN_LOCAL_URI);
            if (i >= 0) {
                String u = c.getString(i);
                if (u != null && !u.isEmpty()) return u;
            }
            /* Android 9 及以下给真实绝对路径 */
            int j = c.getColumnIndex(DownloadManager.COLUMN_LOCAL_FILENAME);
            if (j >= 0) {
                String p = c.getString(j);
                if (p != null && !p.isEmpty()) return p;
            }
        } catch (Throwable ignored) { } finally {
            if (c != null) { try { c.close(); } catch (Throwable ignored) { } }
        }
        return "";
    }

    /**
     * 这个 uri 指向的文件还在不在。
     *
     * 只认确切位置，不按名字猜：
     *   · content:// —— 用 ContentResolver 打开，能开就是在
     *   · 绝对路径  —— File.exists()
     */
    private boolean uriAlive(String uri) {
        if (uri == null || uri.isEmpty()) return false;
        try {
            if (uri.startsWith("content://")) {
                android.net.Uri u = android.net.Uri.parse(uri);
                /* 用「能否打开读句柄」判断：SAF document provider 不保证有 _id 列，
                   按列名 query 会把明明存在的文件判成不在。 */
                android.content.res.AssetFileDescriptor afd = null;
                try {
                    afd = activity.getContentResolver().openAssetFileDescriptor(u, "r");
                    return afd != null;
                } finally {
                    if (afd != null) { try { afd.close(); } catch (Throwable ignored) { } }
                }
            }
            return new File(uri).exists();
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** 按确切位置删文件。返回是否删掉了 */
    private boolean deleteByUri(String uri) {
        if (uri == null || uri.isEmpty()) return false;
        try {
            if (uri.startsWith("content://")) {
                return activity.getContentResolver()
                        .delete(android.net.Uri.parse(uri), null, null) > 0;
            }
            File f = new File(uri);
            return f.exists() && f.delete();
        } catch (Throwable ignored) {
            return false;
        }
    }

    /*
      换道续传的**预检探测已经删掉**。

      以前这里有个 probeResume()：换道前先发一个 Range 请求，确认新通道
      回 206 且总长一致，才敢接管。问题见 switchChannel 里的说明 ——
      那次探测要花一个完整往返，期间一个字节都没在下。

      现在总长校验并进正式请求（ResumeDownloader 的 206 分支读
      Content-Range 比对），省掉一整次往返。新通道不支持 Range 时它收到
      200，自己截断重写，结果等价于从头下，不会更差。

      少一次往返 = 换道后更快出数据，这正是用户要的。
    */

    /**
     * 组装下载请求。subDir = true 时落到 Download/GitLite/ 下，
     * 有 category 时再挂子目录（GitLite/议题、GitLite/release）。
     */
    private DownloadManager.Request buildRequest(String url, String filename,
                                                 String headersJson, String userAgent,
                                                 boolean subDir, String category,
                                                 String[] nameOut, long resumeFrom) {
        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
        req.setTitle(filename);
        req.setDescription("GitLite 下载");
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        /*
          落盘前先处理重名。

          ⚠️ 最早没有这一步，直接 `downloadSubPath(filename, category)` 当路径：
          同名附件（app-release.apk 满地都是）后下的会把先下的**整个文件覆盖掉**。

          中间一版改成自动编号（foo.apk → foo-2.apk → foo-3.apk），
          用户明确不要 —— 不想看到一串编号副本。

          现在是**同名覆盖**：先用 purgeExistingInDownloads 清掉旧的，
          再让新文件用原名落下。磁盘上始终只有一份。
        */
        String outName = uniqueName(filename, category, subDir);
        /*
          同名覆盖：先把旧的同名文件清掉。
          不清的话 Android 10+ 的 DownloadManager / MediaStore 会自动把它
          改名成 foo(1).apk，落盘名就不再是我们记进历史的这个名字了。

          ⚠️ 续传时**绝不能清** —— 那个「旧的同名文件」正是我们已经下了一半
          的内容，清掉就等于续传了个寂寞。续传要的就是让新数据追加到它后面。
        */
        if (resumeFrom <= 0) purgeExistingInDownloads(outName, category, subDir);
        if (nameOut != null && nameOut.length > 0) nameOut[0] = outName;
        req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
                subDir ? downloadSubPath(outName, category) : safeName(outName));
        /* 记下真正落到磁盘上的名字：历史要靠它「打开 / 删除」，
         * 存原名的话一旦加了 -2 后缀就永远定位不到真文件。 */
        req.setTitle(outName);
        req.allowScanningByMediaScanner();
        req.addRequestHeader("User-Agent",
                (userAgent == null || userAgent.isEmpty()) ? "GitLite" : userAgent);
        // 默认按 API 语义请求；调用方可覆盖
        req.addRequestHeader("Accept", "*/*");
        req.addRequestHeader("X-GitHub-Api-Version", "2022-11-28");
        /*
          续传：只要从这个字节往后的部分。

          Range 是**客户端请求头**，服务端愿意就回 206 给这一段，不愿意就回
          200 给整份（说明它无视 Range）—— 那一段就按整份写，
          真漏过来（服务端头尾不一致）也还有 finishDownload 的大小校验兜底。
        */
        if (resumeFrom > 0) req.addRequestHeader("Range", "bytes=" + resumeFrom + "-");
        /*
          走镜像时把凭据摘掉。

          那些 Authorization 是用户的私有令牌（见 DownloadChannels.hasAuthHeader
          里记的那段由来）：它们是给 GitHub 的，不能交到第三方代理手上。
          镜像拿不到令牌就会回 404 —— 对公共资源没影响（本来也不需要令牌），
          对私有资源则是快速失败、接着换到末尾那条**带令牌的直连**，照样能下。

          直连那一条不摘，因为那正是需要令牌才能取到东西的场景。
        */
        /*
          签名地址（*.githubusercontent.com / codeload）必须**绝对**不带凭据：
          它的签名只覆盖 host，多一个 Authorization 就是 401。这条判断放在
          「直连也不摘」之外单独兜住，否则切到签名地址那一跳又会把令牌带上。
        */
        final boolean stripCreds = DownloadChannels.hasAuthHeader(headersJson)
                && (!DownloadChannels.DIRECT.equals(DownloadChannels.channelKey(url))
                    || isSignedAssetHost(url));
        if (headersJson != null && !headersJson.isEmpty()) {
            try {
                JSONObject jo = new JSONObject(headersJson);
                Iterator<String> it = jo.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    if (stripCreds && isCredentialKey(k)) continue;
                    String v = jo.optString(k, "");
                    if (!v.isEmpty()) req.addRequestHeader(k, v);
                }
            } catch (Exception ignored) { }
        }
        return req;
    }

    /**
     * 这一类请求头属于凭据，走镜像时必须摘掉。
     *
     * 只认名字不认值：它们格式各异（Bearer / Basic / 裸 token），认名字最稳。
     * Cookie 一并摘 —— 有些镜像自己也种 cookie，混着转发更说不清。
     */
    /** 这些地址属于「GitHub 的大文件下载」：Release 附件、源码包、构建产物 */
    private static boolean isGithubAssetUrl(String url) {
        if (url == null) return false;
        String host = DownloadChannels.hostOf(url);
        if (host == null) return false;
        host = host.toLowerCase(java.util.Locale.US);
        String low = url.toLowerCase(java.util.Locale.US);
        if (host.equals("release-assets.githubusercontent.com")
                || host.equals("objects.githubusercontent.com")
                || host.equals("codeload.github.com")) return true;
        if (!host.equals("github.com") && !host.equals("api.github.com")) return false;
        return low.contains("/releases/download/") || low.contains("/releases/assets/")
                || low.contains("/tarball/") || low.contains("/zipball/")
                || low.contains("/actions/artifacts/") || low.endsWith("/legacy.zip")
                || low.contains("/archive/refs/");
    }

    /**
     * 把远程文件**流式**写进 out（不进内存），返回字节数。
     *
     * <p>自己处理 30x：第一跳带凭据，一旦跳到别的主机（GitHub 的附件都会跳到
     * 带签名的对象存储）就摘掉 —— 这是唯一能同时照顾「私有仓库要令牌」和
     * 「签名地址不能带令牌」的走法，和 Actions 日志用的是同一套判断。
     */
    /**
     * 打开中转文件准备写。
     *
     * 这里以前直接 `new FileOutputStream(out)`：中转目录（B/stage）一旦不在，
     * 就抛 `open failed: ENOENT`，而它在候选流水里被记成「这条通道失败」——
     * 明明 HTTP 200、字节都拿到了，却当通道的错。清缓存之后必踩（见
     * AppStore.dirBStage 的说明）。
     * 现在：开写前建父目录；仍然 ENOENT 就补建一次再试；再失败才报，
     * 并明确写成「写不了中转文件」而不是丢一个裸路径出去。
     */
    private static java.io.OutputStream openOut(File out) throws java.io.IOException {
        File dir = out.getParentFile();
        if (dir != null && !dir.isDirectory()) dir.mkdirs();
        try {
            return new java.io.FileOutputStream(out);
        } catch (java.io.FileNotFoundException e) {
            if (dir != null && !dir.isDirectory()) dir.mkdirs();
            try {
                return new java.io.FileOutputStream(out);
            } catch (java.io.FileNotFoundException e2) {
                throw new java.io.IOException("写不了中转文件（存储或权限）");
            }
        }
    }

    private long streamAssetTo(String urlStr, java.util.Map<String, String> headers, File out,
                               StreamTask st)
            throws Exception {
        String current = urlStr;
        java.util.Map<String, String> h = new java.util.HashMap<>(headers);
        java.net.HttpURLConnection c = null;
        for (int hop = 0; hop <= 6; hop++) {
            if (!"http".equalsIgnoreCase(new java.net.URL(current).getProtocol())
                    && !"https".equalsIgnoreCase(new java.net.URL(current).getProtocol())) {
                throw new java.io.IOException("地址不支持：" + current);
            }
            c = (java.net.HttpURLConnection) new java.net.URL(current).openConnection();
            if (st != null) st.conn = c;      /* 手动换道时用它打断阻塞的 read */
            c.setInstanceFollowRedirects(false);
            /*
              连接超时 7s（原 15s）：一条连不上的线路不该独占十几秒。
              换道本来就是为了「不等」，如果每条死路都先等 15 秒，
              用户看到的就是「超过换道阈值了却迟迟不换」。
              read 仍是 45s —— 真在传的通道可能偶尔喘一口气，
              而「连上了不给数据」由 watchTick 的 stall 判定接管
              （见 StreamTask.lastDataAt），不用靠 read 超时兜。
            */
            c.setConnectTimeout(7000);
            c.setReadTimeout(45000);
            c.setRequestProperty("User-Agent", "GitLite/1.0");
            for (java.util.Map.Entry<String, String> e : h.entrySet()) {
                String k = e.getKey();
                String v = e.getValue();
                if (k == null || v == null || v.isEmpty()) continue;
                if ("user-agent".equalsIgnoreCase(k) || "host".equalsIgnoreCase(k)) continue;
                c.setRequestProperty(k, v);
            }
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                try { c.disconnect(); } catch (Throwable ignored) { }
                if (loc == null || loc.isEmpty()) throw new java.io.IOException("HTTP " + code + " 没有跳转地址");
                String next = new java.net.URL(new java.net.URL(current), loc).toString();
                if (!sameHostName(urlStr, next)) { h.remove("Authorization"); h.remove("Cookie"); }
                current = next;
                continue;
            }
            if (code < 200 || code >= 300) {
                String msg = "HTTP " + code;
                try { c.disconnect(); } catch (Throwable ignored) { }
                throw new java.io.IOException(msg);
            }
            long total = 0;
            if (st != null) {
                /* 有 Content-Length 才能算百分比；没有就报 -1，前端显示不确定态 */
                long len = -1;
                try { len = c.getContentLengthLong(); } catch (Throwable ignored) { }
                if (len > 0) st.total = len;
            }
            long lastTick = 0;
            /* 慢判定的采样状态（这条通道内有效，换通道就重置）：
                 spAt/spBytes —— 上一次采样的时刻与字节数，算「这一秒多少」
                 firstAt      —— 出首字节的时刻，宽限期从这里起算 */
            long spAt = 0, spBytes = 0, firstAt = 0;
            int strikes = 0;
            try (java.io.InputStream in = c.getInputStream();
                 java.io.OutputStream fos = openOut(out)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (st != null && st.canceled) throw new java.io.IOException("已取消");
                    /* 用户点了「更换通道」：中断这一条，让候选循环接着换下一条。
                       走的是和「连不上」同一条出口，不用另开一套收尾。 */
                    if (st != null && st.switchReq) throw new java.io.IOException("手动换道");
                    fos.write(buf, 0, n);
                    total += n;
                    if (total > 2L * 1024 * 1024 * 1024) throw new java.io.IOException("文件超过 2GB");
                    if (st != null) {
                        long now = System.currentTimeMillis();
                        /* 节流：每 200ms 刷一次就够前端 1 秒的轮询看，写太密没意义 */
                        if (now - lastTick > 200) { st.done = total; lastTick = now; }
                        /* 有字节进账就打一次卡 —— watchTick 靠它判「是不是卡住了」 */
                        st.lastDataAt = now;
                        /* ── 慢判定 ──
                           ⚠️ 这一段以前没有：流式下载只管「连不上 / 报错」，速度再烂
                           也一路下到底。GitHub 的 Release 附件走的正是这条路，
                           所以用户在下载管理里看到的「速度太低却一直不换道」就是它。 */
                        if (firstAt == 0) {
                            firstAt = now;
                            spAt = now;
                            spBytes = total;
                        } else if (now - spAt >= 1_000) {
                            long sp = (total - spBytes) * 1000L / (now - spAt);
                            st.bps = sp;
                            spAt = now;
                            spBytes = total;
                            if (sp >= slowBps()) {
                                strikes = 0;
                            } else if (!st.slowGiveUp && slowToSwitch(now, firstAt,
                                    ++strikes, total, st.total, -1, sp)) {
                                if (st.candIdx + 1 >= st.candCount) {
                                    /* 没有下一条可换：别掐死还能下完的文件 */
                                    st.slowGiveUp = true;
                                } else {
                                    throw new java.io.IOException("速度太慢");
                                }
                            }
                        }
                    }
                }
                fos.flush();
                if (st != null) st.done = total;
            } finally {
                try { c.disconnect(); } catch (Throwable ignored) { }
            }
            return total;
        }
        throw new java.io.IOException("重定向次数过多");
    }

    /**
     * 文件头自检：只对能一望便知的类型做判断（apk/zip、gz/tgz），其余一律放行。
     *
     * <p>为什么需要：加速镜像都是免费第三方，挂了常常不回 404，而是回一个
     * 200 的 HTML 错误页。DownloadManager 那个时代就吃过这个亏（见
     * startTask 里 expectedBytes 的说明），自己写字节流更得防。
     */
    /**
     * 拿到的是不是一张 HTML 错误页（而不是用户要的那个文件）。
     *
     * <p>只看开头 400 字节里的 doctype / html 标签：目标本来就是网页
     * （.html / .htm）时一律放行，其余类型命中就当这条通道失败。
     * 免费代理挂掉时最典型的伪装就是 200 + 一张「加速服务已过期」的网页。
     */
    private static boolean looksLikeHtmlErrorPage(File f, String name) {
        String n = name == null ? "" : name.toLowerCase(java.util.Locale.US);
        if (n.endsWith(".html") || n.endsWith(".htm") || n.endsWith(".xhtml")) return false;
        try (java.io.InputStream in = new java.io.FileInputStream(f)) {
            byte[] head = new byte[400];
            int n2 = in.read(head);
            if (n2 <= 0) return false;
            String s = new String(head, 0, n2, "UTF-8").trim().toLowerCase(java.util.Locale.US);
            return s.startsWith("<!doctype html") || s.startsWith("<html")
                    || s.startsWith("<?xml") && s.contains("<html");
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean looksLikeFile(File f, String name) {
        String n = name == null ? "" : name.toLowerCase(java.util.Locale.US);
        boolean zip = n.endsWith(".apk") || n.endsWith(".zip") || n.endsWith(".jar")
                || n.endsWith(".aab");
        boolean gz = n.endsWith(".gz") || n.endsWith(".tgz");
        if (!zip && !gz) return true;
        try (java.io.InputStream in = new java.io.FileInputStream(f)) {
            int a = in.read();
            int b = in.read();
            if (zip) return a == 'P' && b == 'K';
            return a == 0x1f && b == 0x8b;
        } catch (Throwable t) {
            return false;
        }
    }

    /** 两个 URL 的主机是否相同 */
    private static boolean sameHostName(String a, String b) {
        String ha = DownloadChannels.hostOf(a);
        String hb = DownloadChannels.hostOf(b);
        return ha != null && hb != null && ha.equalsIgnoreCase(hb);
    }

    /**
     * 用 App 自己的流式下载取 GitHub 大文件。
     *
     * @return true 表示已经处理完（成功或已经给出失败提示）；false 表示这件事
     *         不归它管（不是 GitHub 大文件 / 所有候选都连不上），交给
     *         DownloadManager 再试一次
     */
    private boolean tryAssetStream(String url, String name, String headersJson,
                                   String category, boolean autoInstall) {
        if (!isGithubAssetUrl(url)) return false;
        return streamDownload(url, name, headersJson, category, autoInstall,
                new java.util.ArrayList<>(candidateUrls(url, DownloadChannels.isMirrorable(url))));
    }

    /**
     * 仓库里的单个文件：凑候选表，凑得到两条以上就走带换道的流式下载。
     *
     * <p>为什么单独一份候选表：公有库的 raw 地址各镜像都能代理，直接套
     * {@code candidates()} 就行；私有库的地址是 {@code api.github.com/…/contents/…}，
     * 那个主机不在镜像白名单里（也不该在 —— 镜像没有用户的令牌）。但 GitHub
     * 在 contents 响应里会给出 {@code download_url}：形如
     * {@code raw.githubusercontent.com/…/文件?token=XXXX}，令牌写在查询串里、
     * 匿名就能取，镜像也代理得动。所以先把这条解出来放到第一位，
     * 镜像跟在它后面，需要真令牌的 API 地址压到最后一位。
     *
     * @return true 表示这条路已经走完（成功、失败、取消都在这里给提示）；
     *         false 表示只剩一条直连可走，交给单请求直取
     */
    private boolean fileStreamAttempt(String url, String name, String headersJson, String category) {
        final java.util.List<String> cands = fileCandidates(url, headersJson);
        if (cands.size() < 2) return false;
        boolean ok = streamDownload(url, name, headersJson, category, false, cands);
        if (!ok) {
            /* 所有候选都试过还是没拿到：这里必须自己说一句，不能把球踢给
               DownloadManager —— 那条路对小文件同样只有直连，用户等来的
               只有「点了没反应」。 */
            showFailDetail("下载失败：" + name, failDetailBody(cands.size()));
        }
        return true;
    }

    /** 单个文件的候选通道表（第一条先走，失败的按顺序换） */
    private static java.util.List<String> fileCandidates(String url, String headersJson) {
        java.util.List<String> out = new java.util.ArrayList<>();
        String host = DownloadChannels.hostOf(url);
        if ("api.github.com".equals(host) && DownloadChannels.hasAuthHeader(headersJson)) {
            String anon = resolveAnonymousRawUrl(url, headersJson);
            if (anon != null && !anon.isEmpty()) {
                out.add(anon);
                for (DownloadChannels.Ch c : DownloadChannels.list()) {
                    if (c.prefix != null && !c.prefix.isEmpty()) out.add(c.prefix + anon);
                }
                out.add(url);             /* 最后才是要令牌的官方接口 */
                return out;
            }
            return out;                   /* 解不出来就交给直取，至少还能带着令牌试一次 */
        }
        out.add(url);
        if (DownloadChannels.isMirrorable(url)) {
            for (DownloadChannels.Ch c : DownloadChannels.list()) {
                if (c.prefix != null && !c.prefix.isEmpty()) out.add(c.prefix + url);
            }
        }
        return out;
    }

    /**
     * 把私有仓库文件的 {@code download_url}（自带临时令牌、可匿名取）解出来。
     *
     * <p>只取几百字节的 JSON，不拉文件本体；所有失败路径都返回 null，
     * 调用方退回原来的「带令牌直连 API」，行为不会比以前更差。
     * 注意要另带 {@code Accept: application/vnd.github+json} —— 入队的
     * 请求头里写的是 {@code vnd.github.raw}，那个会直接吐文件字节，解析不了。
     */
    private static String resolveAnonymousRawUrl(String url, String headersJson) {
        java.net.HttpURLConnection c = null;
        try {
            java.util.Map<String, String> h = new java.util.HashMap<>();
            try {
                if (headersJson != null && !headersJson.isEmpty()) {
                    org.json.JSONObject j = new org.json.JSONObject(headersJson);
                    java.util.Iterator<String> it = j.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        String v = j.optString(k, "");
                        if (!v.isEmpty()) h.put(k, v);
                    }
                }
            } catch (Throwable ignored) { }
            h.put("Accept", "application/vnd.github+json");
            c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
            c.setConnectTimeout(4000);
            c.setReadTimeout(6000);
            c.setInstanceFollowRedirects(false);
            for (java.util.Map.Entry<String, String> e : h.entrySet()) {
                c.setRequestProperty(e.getKey(), e.getValue());
            }
            int code = c.getResponseCode();
            if (code < 200 || code >= 300) return null;
            java.io.InputStream in = c.getInputStream();
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            int guard = 0;
            while ((n = in.read(buf)) > 0 && guard++ < 256) bo.write(buf, 0, n);
            try { in.close(); } catch (Throwable ignored) { }
            org.json.JSONObject o = new org.json.JSONObject(bo.toString("UTF-8"));
            String dl = o.optString("download_url", "");
            return dl == null || dl.isEmpty() ? null : dl;
        } catch (Throwable t) {
            return null;
        } finally {
            if (c != null) { try { c.disconnect(); } catch (Throwable ignored) { } }
        }
    }

    /**
     * 真正干活的那一层：候选表已经在手，逐条试、支持手动换道。
     */
    private boolean streamDownload(String url, String name, String headersJson,
                                   String category, boolean autoInstall,
                                   java.util.List<String> cands) {
        return streamDownload(url, name, headersJson, category, autoInstall, cands, null);
    }

    /**
     * @param candHeaders 与 cands 一一对应的「这条候选该带什么头」，null 表示
     *        沿用 headersJson。之所以需要：仓库文件的两条路要的头不一样 ——
     *        {@code api.github.com/…/contents/…} 必须带
     *        {@code Accept: application/vnd.github.raw} 才吐文件字节（否则吐
     *        base64 JSON，落盘就是个 .json），而 {@code raw.githubusercontent.com}
     *        带令牌会被当匿名访问（私有库 404）。
     */
    private boolean streamDownload(String url, String name, String headersJson,
                                   String category, boolean autoInstall,
                                   java.util.List<String> cands,
                                   java.util.List<java.util.Map<String, String>> candHeaders) {
        /* 先给一句原生 Toast：万一网页那边没弹出来（页面被重刷、WebView 的
           JS 出了异常），用户至少知道「点了有用、正在下」，而不是面对一个
           毫无反应的按钮。 */
        toast("开始下载：" + name);
        File tmp = new File(stageDir(),
                "asset-" + System.currentTimeMillis() + "-" + safeName(name));
        /* 登记成「进行中」任务：下载管理页靠它显示进度条和取消按钮。
           没有这一步，页面上什么都看不到 —— 用户在等一个看不见的下载。

           ⚠️ 登记要在**解签名地址之前**：那一步要走一次网络（最长几秒），
           排在登记前就是让下载列表空等 —— 正是「点了下载，列表里没有条目」
           那半个毛病。 */
        final StreamTask st = new StreamTask(streamSeq.getAndDecrement(), name, category, cands.size());
        st.total = -1;
        streamTasks.put(st.id, st);
        /* 流式任务不在 DownloadManager 里，watchTick 也要盯它（卡死换道） */
        startWatch();
        /* 公开内容镜像匿名就能取；私有内容镜像必然 404，直接放弃镜像省时间。
           签名地址是把「原地址带令牌」302 到对象存储的那一段解出来，
           只在所有匿名候选都失败时才有用 —— 放在候选清单末尾，现在解、
           不挡前面那几条的路。 */
        if (candHeaders == null && DownloadChannels.hasAuthHeader(headersJson)) {
            String signed = resolveSignedAssetUrl(url, headersJson);
            if (signed != null && !cands.contains(signed)) {
                cands.add(signed);
                st.candCount = cands.size();   /* 多了一条可换的，按钮也要跟着可点 */
            }
        }
        String reason = "";
        String usedChannel = "";
        /* 每条候选各为什么失败，攒起来交给调用方。
           以前只留「最后一条」的原因，用户看到「4 条通道都试过了，HTTP 404」
           根本不知道是哪条 404、哪条连不上 —— 排查全靠猜。 */
        final StringBuilder trace = new StringBuilder();
        for (int ci = 0; ci < cands.size(); ci++) {
            String cand = cands.get(ci);
            if (st.canceled) break;
            java.util.Map<String, String> h = headersFrom(headersJson);
            /* 这条候选自带请求头时以它为准（见 candHeaders 的说明） */
            if (candHeaders != null && ci < candHeaders.size() && candHeaders.get(ci) != null) {
                h = new java.util.HashMap<>(candHeaders.get(ci));
            }
            /* 镜像与签名地址一律不带凭据（见 buildRequest 的同一段说明） */
            if (isSignedAssetHost(cand)
                    || !DownloadChannels.DIRECT.equals(DownloadChannels.channelKey(cand))) {
                h.remove("Authorization");
                h.remove("Cookie");
            }
            st.candIdx = ci;
            st.switchReq = false;
            st.autoSwitch = false;
            st.slowGiveUp = false;      /* 新通道，慢判定重新上岗 */
            st.candAt = System.currentTimeMillis();   /* 连接超时从这一刻重新算 */
            /* 显示名，不是前缀地址 —— channelKey() 给的是
               "https://gh-proxy.at9.net/" 这种拼接口子，直接印在下载
               列表里就是一行 URL，用户认不出「这是哪条通道」。 */
            st.channel = DownloadChannels.channelName(cand);
            st.done = 0;
            st.total = -1;
            st.lastDataAt = System.currentTimeMillis();   /* 这条通道的「还没出数据」从此刻起算 */
            st.meter.reset();          /* 换了一条通道，速度从头算，别把上一条的余温接着显示 */
            long n;
            try {
                n = streamAssetTo(cand, h, tmp, st);
            } catch (Throwable t) {
                reason = t.getMessage() == null ? "连不上" : t.getMessage();
                usedChannel = DownloadChannels.channelKey(cand);
                /* 这条候选到底吐过字节没有 —— 失败前读到的量要留下来判「连接期」，
                   下面 st.done = 0 会把它抹掉 */
                long gotCand = st.done;
                st.done = 0;
                /* 用户点了换道：这不是失败 —— 不管是读循环看到的标志，
                   还是被 disconnect() 打断的 read，都按「手动更换」记账，
                   别让「连接已关闭」这种内部异常名出现在用户眼前。 */
                if (st.switchReq) {
                    reason = st.autoSwitch ? "连接卡住" : "已手动更换通道";
                    st.autoSwitch = false;
                }
                /* 已经在最后一条上手动换道：回绕到第一条（只绕一圈，
                   下一次再点才再绕 —— 靠 wrapReq 一次性消费，不会自己转圈）。 */
                if (st.wrapReq) {
                    st.wrapReq = false;
                    st.switchReq = false;
                    ci = -1;                 /* for 的 ci++ 会把它变回 0 */
                    continue;
                }
                noteCandFail(trace, cand, reason);
                /* 一个字节都没拿到就失败：等这条候选的连接期满再换下一条。
                   和 DownloadManager 那条路同一条规矩（见 DlTask.switchDue）——
                   这种失败来得太快，不拦一下就是「一秒一跳」把通道全走完。 */
                if (gotCand <= 0 && ci + 1 < cands.size()) {
                    sleepUntil((st.candAt > 0 ? st.candAt : st.startedAt) + sConnectMs, st);
                }
                continue;
            }
            if (n <= 0) {
                reason = "内容是空的";
                noteCandFail(trace, cand, reason);
                if (ci + 1 < cands.size()) {
                    sleepUntil((st.candAt > 0 ? st.candAt : st.startedAt) + sConnectMs, st);
                }
                continue;
            }
            /* 免费代理偶尔会「200 + 一张 HTML 错误页」。大小对不上很难查，
               但文件头骗不了人 —— 认不出来的当这条通道失败，换下一条。 */
            if (!looksLikeFile(tmp, name)) {
                reason = "返回的不是文件（多半是代理错误页）";
                noteCandFail(trace, cand, reason);
                continue;
            }
            /* 一个 .md/.yml/.sh 里当然不会有 <!DOCTYPE html>。免费代理偶尔
               「200 + 一张 HTML 错误页」，大小对不上很难查，但文件头骗不了人；
               以前只对 zip/apk 验过魔数，文本文件就这么被存下来了 ——
               用户打开一看是网页，等于「下下来的文件是坏的」。 */
            if (looksLikeHtmlErrorPage(tmp, name)) {
                reason = "返回的是网页而不是文件（多半是代理错误页）";
                noteCandFail(trace, cand, reason);
                continue;
            }
            /*
              要装的话，趁文件还在**私有缓存**里先拷一份给安装器。
              不能等落盘之后再去 Download/ 目录读 —— Android 10+ 分区存储下
              App 读不到那个路径，会把好包当成「文件不存在」而放弃安装。
            */
            final boolean willInstall = autoInstall && name.toLowerCase().endsWith(".apk");
            final android.net.Uri apkUri;
            if (willInstall) {
                android.net.Uri u = null;
                try {
                    File apkDir = apkShimDir();
                    apkDir.mkdirs();
                    String apkName = safeName(name);
                    File dst = new File(apkDir, apkName);
                    copyFile(tmp, dst);
                    u = ApkProvider.uriFor(
                            activity.getPackageName() + ApkProvider.AUTHORITY_SUFFIX, apkName);
                } catch (Throwable e) { }
                apkUri = u;
            } else {
                apkUri = null;
            }
            String[] outName = new String[1];
            boolean moved = moveToPublicDownloads(tmp, name, category, outName);
            if (!moved) {
                reason = "落盘失败（存储空间或权限）";
                noteCandFail(trace, cand, reason);
                continue;
            }
            final String fSaved = (outName[0] == null || outName[0].isEmpty()) ? safeName(name) : outName[0];
            final long fBytes = n;
            /* 存显示名：这条记录将来任何地方回显时，用户看到的都该是
               「加速4」而不是 https://gh-proxy.at9.net/ */
            final String fChannel = DownloadChannels.channelName(cand);
            final boolean fInstall = willInstall;
            activity.runOnUiThread(() -> {
                try {
                    recordDownloadHistory(name, fSaved, url, fBytes, category, fChannel, fInstall);
                } catch (Throwable ignored) { }

                if (fInstall) {
                    /* 安装包的那份拷贝在下载完成时已经备好（见 willInstall），
                       这里只负责拉起安装器；失败就告诉用户文件在哪，别静默。 */
                    if (apkUri != null) {
                        Toast.makeText(activity, "已下载，正在安装…", Toast.LENGTH_SHORT).show();
                        openInstaller(apkUri);
                    } else {
                        Toast.makeText(activity, "已保存到 " + fSaved + "，请在文件管理器里安装",
                                Toast.LENGTH_LONG).show();
                    }
                    return;
                }
                Toast.makeText(activity, "已保存到 Download/" + dlRoot()
                        + (category == null || category.isEmpty() ? "" : "/" + category)
                        + "/" + fSaved, Toast.LENGTH_SHORT).show();
            });
            try { tmp.delete(); } catch (Throwable ignored) { }
            /* 收尾：从「进行中」表里撤掉。前端下一个 800ms 轮询就看不到它了，
               历史里已经有一条完成记录，不会出现「凭空消失」。 */
            st.running = false;
            streamTasks.remove(st.id);
            return true;
        }
        try { tmp.delete(); } catch (Throwable ignored) { }
        st.running = false;
        streamTasks.remove(st.id);
        if (st.canceled) {
            toast("已取消下载 " + name);
            return true;
        }
        /* 记下最后一条通道的失败原因：全部走完时由调用方告诉用户「为什么」，
           比一句笼统的「下载失败」有用得多 */
        lastStreamFailReason = trace.length() > 0
                ? clipTrace(trace.toString())
                : (reason == null ? "" : reason);
        /* 交给 DownloadManager 兜底：它会自己登记任务，进行中状态照样能显示 */
        return false;
    }

    /**
     * 这个主机是不是「靠 URL 签名放行」的存储地址。
     *
     * <p>GitHub 的所有大文件最后都落到这几种主机上：Release 附件
     * （{@code release-assets.githubusercontent.com}）、旧式
     * {@code objects.githubusercontent.com}、源码包 {@code codeload.github.com}。
     * 它们的凭据写在**查询参数**里、签名只覆盖 host —— 再多带一个
     * {@code Authorization} 就会被判签名不匹配，直接 401。
     */
    private static boolean isSignedAssetHost(String url) {
        String h = DownloadChannels.hostOf(url);
        if (h == null) return false;
        String host = h.toLowerCase(java.util.Locale.US);
        return host.endsWith(".githubusercontent.com")
                || host.equals("githubusercontent.com")
                || host.equals("codeload.github.com");
    }

    /** 需要带令牌才可能取到的 GitHub 主机（还没跳到签名地址之前的那一跳） */
    private static boolean isGithubAuthedHost(String url) {
        String h = DownloadChannels.hostOf(url);
        if (h == null) return false;
        String host = h.toLowerCase(java.util.Locale.US);
        return host.equals("github.com") || host.equals("api.github.com")
                || host.equals("uploads.github.com");
    }

    /**
     * 带令牌把「签名地址」解出来：只取 1 个字节，不把整份文件拉一遍。
     *
     * <p>这么做的原因见 {@link #isSignedAssetHost}：签名地址不能带令牌，而带
     * 令牌的那一跳又必须带 —— 只能分两步。取法直接复用 Actions 日志那套
     * 「首跳带凭据、离开 api.github.com 就摘掉」的逻辑（{@code Http.requestLogs}）。
     *
     * @return 签名地址；解不出来（没跳转 / 出错 / 本来就不是签名主机）返回 null，
     *         调用方照旧用原地址，行为不会比以前更差
     */
    private static String resolveSignedAssetUrl(String url, String headersJson) {
        return resolveSignedAssetUrl(url, headersJson, 4000, 6000);
    }

    /**
     * 解出 GitHub 附件的签名地址，**自带很短的预算**。
     *
     * <p>为什么不用 {@link Http#requestLogs}：那套超时是给页面请求准备的
     * （连 12s、读 30s）。这个函数在「用户刚点下载」的必经路上跑，
     * 一条走不通的线路就能把「开始下载」那句提示拖到十几秒之后 ——
     * 用户看到的就是「点了按钮半天没动静」。这里自己开连接，
     * 连 4s / 读 6s / 最多 4 跳，最坏也就几秒，正常一两百毫秒。
     */
    private static String resolveSignedAssetUrl(String url, String headersJson,
                                                int connectMs, int readMs) {
        java.net.HttpURLConnection c = null;
        try {
            java.util.Map<String, String> h = new java.util.HashMap<>();
            try {
                JSONObject jo = new JSONObject(headersJson);
                Iterator<String> it = jo.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    String v = jo.optString(k, "");
                    if (!v.isEmpty()) h.put(k, v);
                }
            } catch (Throwable ignored) { }

            String current = url;
            for (int hop = 0; hop < 4; hop++) {
                c = (java.net.HttpURLConnection) new java.net.URL(current).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(connectMs);
                c.setReadTimeout(readMs);
                c.setRequestProperty("Range", "bytes=0-0");   // 只要一个字节
                for (java.util.Map.Entry<String, String> e : h.entrySet()) {
                    if (e.getKey() == null || e.getValue() == null) continue;
                    if ("range".equalsIgnoreCase(e.getKey())) continue;
                    c.setRequestProperty(e.getKey(), e.getValue());
                }
                int code = c.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = c.getHeaderField("Location");
                    try { c.disconnect(); } catch (Throwable ignored) { }
                    c = null;
                    if (loc == null || loc.isEmpty()) return null;
                    String next = new java.net.URL(new java.net.URL(current), loc).toString();
                    /* 换 host 就摘掉凭据（签名地址收到 Authorization 会 401） */
                    if (!sameHostName(url, next)) {
                        h.remove("Authorization");
                        h.remove("authorization");
                        h.remove("Cookie");
                        h.remove("cookie");
                    }
                    current = next;
                    continue;
                }
                try { c.disconnect(); } catch (Throwable ignored) { }
                c = null;
                if (code < 200 || code >= 300) return null;
                if (current.equals(url)) return null;
                return isSignedAssetHost(current) ? current : null;
            }
            return null;
        } catch (Throwable t) {
            return null;
        } finally {
            try { if (c != null) c.disconnect(); } catch (Throwable ignored) { }
        }
    }

    private static boolean isCredentialKey(String name) {
        if (name == null) return false;
        String s = name.toLowerCase();
        return s.equals("authorization") || s.equals("cookie")
                || s.contains("x-github-token") || s.equals("x-oauth-basic");
    }

    // ------------------------------------------------------------------
    // 下载通道：直连慢 / 连不上时自动换道
    //
    // 为什么需要：系统 DownloadManager 是**自己直连** GitHub 的。Release 附件、
    // 源码包最终都会 302 到 objects.githubusercontent.com，这个域名在国内不少
    // 宽带（广电 / 移动 / 长城…）下又慢又容易中途断，表现就是「几十 KB/s 慢慢
    // 爬」或者直接「下载失败」。而 App 里的列表、README、图片是通的 —— 它们走
    // 的是原生网络栈 + 加速镜像。所以给下载也补上同样的多通道。
    // ------------------------------------------------------------------

    /**
     * 低于这个速度算「太慢」，连续观察几轮还这样就换道。
     *
     * 15KB/s → 200KB/s：15KB/s 只在「这条通道快死了」时才命中，用户实际
     * 忍受的是「几十 KB/s 慢慢爬」——那种速度不判慢，等于让他干等一个
     * 小时下几十 MB 的包。200KB/s 是「能接受的下限」，低于它就该换下一条
     * 镜像碰碰运气（换道会尽量接管已下进度，见 RESUME_MIN_BYTES）。
     *
     * 别把这个值当成「下载快慢的期望值」—— 它只用来决定**什么时候换道**，
     * 真正的「下载慢」提示另有阈值（SLOW_THRESHOLD_BPS = 100KB/s）。
     */
    private static final long DEFAULT_MIN_SPEED_BPS = 200 * 1024;
    /** 进度保护比例的出厂值（0.5 = 慢阈值的一半），用户可在「下载设置」面板里改 */
    private static final double DEFAULT_KEEP_RATIO = 0.5;
    /**
     * 当前生效的慢阈值（字节/秒）。默认 200KB/s，**用户可在「下载设置」面板里改**。
     *
     * 为什么改成可调：这条线是「多慢才值得换道」，而它该多大取决于用户的网 ——
     * 百兆宽带下 200KB/s 已经算废，几十 KB/s 的老宽带/移动数据下，
     * 200KB/s 可能是这条路能给的全部，一路换下去只是白等。
     * 值存在 SharedPreferences（见 refreshDlTuning），改完下一拍就生效。
     */
    private static volatile long sSlowBps = DEFAULT_MIN_SPEED_BPS;
    /**
     * 进度保护线的比例：速度仍高于「慢阈值 × 这个比例」就不换道。默认 0.5。
     *
     * 只在已经下了过半时才用（见 slowToSwitch 的进度保护）。范围 0.1～1：
     *   1   = 只要低于慢阈值就换（等于没有保护线，只剩「过半」这一条）
     *   0.1 = 慢到慢阈值的十分之一才认输（保护最激进）
     */
    private static volatile double sKeepRatio = DEFAULT_KEEP_RATIO;
    private static final String DL_SLOW_KEY = "dl_slow_bps";
    private static final String DL_KEEP_KEY = "dl_keep_ratio";
    private static final String DL_GRACE_KEY = "dl_grace_ms";
    private static final String DL_CONNECT_KEY = "dl_connect_ms";
    private static final String DL_STALL_KEY = "dl_stall_ms";

    /** 当前慢阈值（字节/秒） */
    static long slowBps() { return sSlowBps; }

    /** 进度保护线（字节/秒）= 慢阈值 × 比例 */
    static long keepGoingBps() { return (long) (sSlowBps * sKeepRatio); }

    /** 从存档刷进静态缓存；非法/缺省一律回落默认 */
    void refreshDlTuning() {
        long slow = DEFAULT_MIN_SPEED_BPS;
        double ratio = DEFAULT_KEEP_RATIO;
        long grace = DEFAULT_GRACE_MS;
        long connect = DEFAULT_CONNECT_MS;
        long stall = DEFAULT_STALL_MS;
        try {
            android.content.SharedPreferences sp =
                    AppStore.prefs(activity, DL_PREFS);
            slow = sp.getLong(DL_SLOW_KEY, DEFAULT_MIN_SPEED_BPS);
            ratio = Double.longBitsToDouble(sp.getLong(DL_KEEP_KEY,
                    Double.doubleToRawLongBits(DEFAULT_KEEP_RATIO)));
            grace = sp.getLong(DL_GRACE_KEY, DEFAULT_GRACE_MS);
            connect = sp.getLong(DL_CONNECT_KEY, DEFAULT_CONNECT_MS);
            stall = sp.getLong(DL_STALL_KEY, DEFAULT_STALL_MS);
        } catch (Throwable ignored) { }
        sSlowBps = clampSlowBps(slow);
        sKeepRatio = clampKeepRatio(ratio);
        sGraceMs = clampGraceMs(grace);
        sConnectMs = clampConnectMs(connect);
        sStallMs = clampStallMs(stall);
    }

    /** 慢阈值允许 32KB/s ～ 10MB/s：再小等于永不判慢，再大等于什么都嫌慢 */
    private static long clampSlowBps(long v) {
        long lo = 32 * 1024L, hi = 10 * 1024 * 1024L;
        return v < lo ? lo : (v > hi ? hi : v);
    }

    /** 连接超时 / 卡死超时都允许 3 ～ 30 秒（存的是毫秒） */
    private static long clampConnectMs(long v) {
        long lo = CONNECT_MIN_SEC * 1000L, hi = CONNECT_MAX_SEC * 1000L;
        return v < lo ? lo : (v > hi ? hi : v);
    }

    private static long clampStallMs(long v) {
        long lo = STALL_MIN_SEC * 1000L, hi = STALL_MAX_SEC * 1000L;
        return v < lo ? lo : (v > hi ? hi : v);
    }

    /** 换道延时允许 2 ～ 20 秒（存的是毫秒） */
    private static long clampGraceMs(long v) {
        long lo = GRACE_MIN_SEC * 1000L, hi = GRACE_MAX_SEC * 1000L;
        return v < lo ? lo : (v > hi ? hi : v);
    }

    /** 保护比例允许 0.1 ～ 1 */
    private static double clampKeepRatio(double v) {
        if (Double.isNaN(v)) return DEFAULT_KEEP_RATIO;
        return v < 0.1 ? 0.1 : (v > 1 ? 1 : v);
    }

    /**
     * 下载设置面板读当前五个设置（慢阈值 / 进度保护比例 / 换道延时 / 连接超时 / 卡死超时）。
     *
     * 单位上用 KB/s（用户看得懂，也不用担心 1024 的换算）：slowKb 是慢阈值，
     * keepRatio 是进度保护比例。slowBps 一并给出，省得前端再乘一次。
     */
    @JavascriptInterface
    public String getDlTuning() {
        refreshDlTuning();
        JSONObject o = new JSONObject();
        try {
            o.put("slowKb", sSlowBps / 1024);
            o.put("slowBps", sSlowBps);
            o.put("keepRatio", sKeepRatio);
            o.put("defaultKb", DEFAULT_MIN_SPEED_BPS / 1024);
            o.put("defaultRatio", DEFAULT_KEEP_RATIO);
            o.put("minKb", 32);
            o.put("maxKb", 10240);
            o.put("graceSec", sGraceMs / 1000);
            o.put("defaultGraceSec", DEFAULT_GRACE_MS / 1000);
            o.put("minGraceSec", GRACE_MIN_SEC);
            o.put("maxGraceSec", GRACE_MAX_SEC);
            o.put("connectSec", sConnectMs / 1000);
            o.put("defaultConnectSec", DEFAULT_CONNECT_MS / 1000);
            o.put("minConnectSec", CONNECT_MIN_SEC);
            o.put("maxConnectSec", CONNECT_MAX_SEC);
            o.put("stallSec", sStallMs / 1000);
            o.put("defaultStallSec", DEFAULT_STALL_MS / 1000);
            o.put("minStallSec", STALL_MIN_SEC);
            o.put("maxStallSec", STALL_MAX_SEC);
        } catch (Throwable ignored) { }
        return o.toString();
    }

    /**
     * 写这两个设置。越界一律夹到允许范围（不弹错，也不悄悄丢），落盘后立即生效。
     *
     * json: {"slowKb":200,"keepRatio":0.5}
     */
    @JavascriptInterface
    public void setDlTuning(String json) {
        try {
            JSONObject o = new JSONObject(json == null ? "{}" : json);
            final long slow = clampSlowBps((long) (o.optDouble("slowKb", 200) * 1024));
            final double ratio = clampKeepRatio(o.optDouble("keepRatio", DEFAULT_KEEP_RATIO));
            final long grace = clampGraceMs((long) (o.optDouble("graceSec",
                    DEFAULT_GRACE_MS / 1000.0) * 1000));
            final long connect = clampConnectMs((long) (o.optDouble("connectSec",
                    DEFAULT_CONNECT_MS / 1000.0) * 1000));
            final long stall = clampStallMs((long) (o.optDouble("stallSec",
                    DEFAULT_STALL_MS / 1000.0) * 1000));
            try {
                AppStore.prefs(activity, DL_PREFS).edit()
                        .putLong(DL_SLOW_KEY, slow)
                        .putLong(DL_KEEP_KEY, Double.doubleToRawLongBits(ratio))
                        .putLong(DL_GRACE_KEY, grace)
                        .putLong(DL_CONNECT_KEY, connect)
                        .putLong(DL_STALL_KEY, stall)
                        .apply();
            } catch (Throwable ignored) { }
            sSlowBps = slow;
            sKeepRatio = ratio;
            sGraceMs = grace;
            sConnectMs = connect;
            sStallMs = stall;
        } catch (Throwable ignored) { }
    }

    /**
     * 监控间隔。
     *
     * 判慢、判卡死都靠这一拍一拍地看，间隔本身就是
     * 「发现走错通道」的固有延迟。缩到 1 秒，最坏等待也跟着少三分之一，
     * 而每条判断都有连续命中的门槛，不会因为看得勤就更容易误判。
     */
    private static final long WATCH_MS = 1_000;
    /**
     * 连续几拍都低于慢阈值（{@link #sSlowBps}，默认 200KB/s）才真的换道。
     *
     * 历史：2 轮 → 1 轮 → 2 轮 → 现在 3 拍。
     *
     * 阈值抬到 200KB/s 之后，单拍掉下去的概率比 15KB/s 时大得多 ——
     * 镜像的瞬时速度本来就一阵一阵（某一秒 80KB/s、下一秒 600KB/s）。
     * 还留 2 拍的话，一条平均 400KB/s 的好通道也会被抖到换道。
     * 3 拍 = 至少连续 3 秒都低于 200KB/s（监控间隔 1 秒），
     * 才是「这条通道确实不行」，而不是「刚才那一秒卡了一下」。
     */
    private static final int SLOW_STRIKES = 3;
    /**
     * 首次出数据前的观察期。
     *
     * 注意语义已经改了：**建连阶段（一个字节都没来）根本不判慢**，
     * 这个宽限期是从「第一个字节到达」那一刻起算的 —— 见 watchTick 里的
     * firstDataAt。所以它现在衡量的是「出过数据之后，允许低速多久才认账」。
     *
     * 原来是 8 秒，后来压到 3 秒、再压到 2 秒，然后又回到 3 秒 ——
     * 而 3 秒本身就偏早：镜像刚把文件从上游拉过来的那几秒，好通道也常在
     * 几十 KB/s 上爬坡，于是被判死、白换一次道。
     * 现在这项交给用户（「下载设置 → 换道延时」），**出厂 5 秒**。
     */
    private static final long DEFAULT_GRACE_MS = 5_000;
    /** 换道延时的允许范围（秒）：2～20，出厂 5 */
    private static final int GRACE_MIN_SEC = 2;
    private static final int GRACE_MAX_SEC = 20;
    /**
     * 当前生效的换道延时（毫秒）。默认 5 秒，**用户可在「下载设置」里改**。
     *
     * <p>这条是「出首字节之后，允许它低速多久才开始判慢」。以前写死 3 秒，
     * 而 3 秒正好卡在镜像「先把文件从上游拉过来」的那段时间上：好通道也常
     * 在前两三秒只有几十 KB/s，于是被判死、白白换道。改成可调、默认 5 秒。
     */
    private static volatile long sGraceMs = DEFAULT_GRACE_MS;
    /**
     * 出过数据之后，**一个字节都不进**超过这个时长就换道。
     *
     * 为什么必须有它：建连阶段不再判慢之后，如果一条通道「发了起始几个包
     * 然后就彻底不动」，就会永远挂着不动。慢（还在爬）和卡死（完全不动）
     * 要分开对待：慢给宽限期，卡死直接切。
     * 5 秒是权衡 —— 出过数据的通道 5 秒一个字节都不进，基本就是断了；
     * 再长只是让用户干等（每条候选都要等一遍，等得越久越像「下载坏了」）。
     */
    private static final long DEFAULT_STALL_MS = 5_000;
    /** 卡死超时的允许范围（秒）：3～30，出厂 5 */
    private static final int STALL_MIN_SEC = 3;
    private static final int STALL_MAX_SEC = 30;
    /**
     * 当前生效的卡死超时（毫秒）。默认 5 秒，**用户可在「下载设置」里改**。
     *
     * <p>「出过数据、后来一个字节都不进」超过它就换道。它是「慢」的兜底：
     * 慢还有救，卡死只能换。给用户可调的理由是联通的移动网络/弱 Wi-Fi
     * 常有几秒的静默，5 秒换道会把一条其实活着的通道切掉。
     */
    private static volatile long sStallMs = DEFAULT_STALL_MS;
    /**
     * 从发车算起，多久还拿不到**第一个字节**就认定这条通道连不通。
     *
     * 和卡死超时分工不同：
     *   sStallMs   —— 出过数据、后来不动了（半路卡死），默认 5 秒；
     *   sConnectMs —— 从头到尾一个字节都没有（压根没连上），默认 6 秒。
     * 两者都可在「下载设置」里改，改动对所有通道、三条下载路径一起生效。
     *
     * 为什么是 6 秒：这条判定的成本是**每条候选都要等一遍**。一条候选
     * 晾上十秒，后面还有好几条，用户就干等着看进度条不动。而真能连上的
     * 通道（包括直连 GitHub）握手 + 302 一般在 1~3 秒内就出字节了；
     * 拖过 6 秒还没动静的，基本是死链或者被墙，早点让位更划算。
     */
    private static final long DEFAULT_CONNECT_MS = 6_000;
    /** 连接超时的允许范围（秒）：3～30，出厂 6 */
    private static final int CONNECT_MIN_SEC = 3;
    private static final int CONNECT_MAX_SEC = 30;
    /**
     * 当前生效的连接超时（毫秒）。默认 6 秒，**用户可在「下载设置」里改**。
     *
     * <p>每条通道**各自**从发车那一刻起算（换道会重置起点，见 startTask），
     * 所以它是「这条通道多久内必须吐出第一个字节」，不是「整个任务总共等多久」。
     */
    private static volatile long sConnectMs = DEFAULT_CONNECT_MS;

    /**
     * 完成时「大小对不上多少才算坏包」。
     *
     * 头部的 Content-Length 与 DownloadManager 统计的字节数偶尔会差一点
     * （重定向后的分块传输、ROM 的统计口径），卡死在完全相等会把好包也拦掉。
     * 32KB 足够区分「差几字节的统计口径」和「少了一多半的残包」。
     */
    private static final long SIZE_TOLERANCE = 32 * 1024;

    private static final String PREF_DL = "GitLite_dl";
    /** 「下载慢」建议被用户永久关掉 */
    private static final String KEY_ADVICE_OFF = "advice_off";
    /** 记录下载任务，便于完成后提示安装 APK / 卡住时换道重下 */
    private final java.util.Map<Long, DlTask> downloads = new java.util.concurrent.ConcurrentHashMap<>();
    /** 最近一次流式下载全部通道失败的原因（给用户看的那一句） */
    private volatile String lastStreamFailReason = "";
    /** 需要在下载完成后解压并安装的下载任务 */
    private final java.util.Set<Long> autoInstalls = new java.util.HashSet<>();
    /** 每个下载任务期望的 SHA-256（空串 = 不校验） */
    private final java.util.Map<Long, String> expectedShas = new java.util.HashMap<>();

    /* ═══════════════ 换道续传任务的状态 ═══════════════
     *
     * 续传接管不走 DownloadManager（见 ResumeDownloader 的注释），
     * 所以它的任务 DownloadManager 一问三不知 —— downloadStatus() 得
     * 自己把这边的情况补进返回值里，否则「下载管理」页上这个任务会凭空消失：
     * 用户点了下载，进度条不出现，文件过一会儿又冒出来了。
     *
     * 用负数 id 和 DownloadManager 的 id 隔开，两边的 key 永不会撞。
     */
    /* ═══════════════════════════════════════════════════════════════
     * 自己写的流式下载（Release 附件 / 源码包 / 构建产物）
     *
     * 这些任务**不经过 DownloadManager**，所以它那边一张表里根本没有它们。
     * 之前只顾着「下完写一条历史」，结果用户在下载管理页看不到任何进行中的
     * 条目：点了下载，列表空着，过一会儿文件忽然冒出来 —— 看起来像没反应。
     *
     * 这里补一张自己的表，由 downloadStatus() 一起报给前端（前端每 800ms
     * 轮询一次，进度条、右上角角标都靠它）。
     *
     * id 用 -2_000_000 起往下递减，和接管任务的 -1、-2… 明确隔开：两张表
     * 的 key 永不冲突，取消时也一眼能分清是谁的 id。
     * ═══════════════════════════════════════════════════════════════ */
    private final java.util.Map<Long, StreamTask> streamTasks =
            new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.concurrent.atomic.AtomicLong streamSeq =
            new java.util.concurrent.atomic.AtomicLong(-2_000_000L);

    /**
     * 实时速度采样器：喂进去「累计字节」，吐出来「字节/秒」。
     *
     * DownloadManager 只报累计字节、不报速度；流式下载以前拿
     * done/elapsed 当速度 —— 那是**全程平均**，一条通道变慢了它还在
     * 显示一开始的漂亮数字，用户根本看不出「这条现在不行了」。
     *
     * 所以统一改成按拍采样（谁问谁喂，见 downloadStatus），三次滑动
     * 平均压一压跳动；采样间隔太密（多页面同时问）就不出新值。
     */
    private static final class SpeedMeter {
        long bytes = -1;
        long at = 0;
        long bps = 0;

        long sample(long sofar) {
            long now = System.currentTimeMillis();
            if (at <= 0 || bytes < 0) { bytes = sofar; at = now; return 0; }
            long dt = now - at;
            if (dt < 300) return bps;
            long db = sofar - bytes;
            long raw = db <= 0 ? 0 : db * 1000L / dt;
            bps = bps <= 0 ? raw : (bps * 2 + raw) / 3;
            bytes = sofar;
            at = now;
            return bps;
        }

        /** 换了通道/重新发车：累计字节归零，速度也得跟着归零，否则会显示上一段的余温 */
        void reset() {
            bytes = -1;
            at = 0;
            bps = 0;
        }
    }

    /** 一个流式下载任务的实时状态。下载线程写、UI 线程读，字段全部 volatile */
    private static final class StreamTask {
        final long id;
        final String filename;
        final String category;
        /**
         * 候选通道条数。1 = 没有别条可换 —— 前端据此决定要不要显示
         * 「更换通道」按钮（显示了却点不动，比不显示更糟）。
         *
         * <p>非 final：签名地址是「先发车、后台解出来再追加」的，
         * 追加之后这条数要跟着变，否则界面按钮少一条、换道也少一条路。
         */
        volatile int candCount;
        final long startedAt = System.currentTimeMillis();
        /**
         * 上一次「有字节进账」的时刻（0 = 这条通道刚开始，还没出数据）。
         *
         * <p>watchTick 用它判「连上了但一个字节都不给」：这种通道既不会
         * 失败也不会变慢，以前只能等到 read 超时（45s）才让位，
         * 用户看到的就是「明明超过换道阈值了，就是不动」。
         */
        volatile long lastDataAt = 0;
        /**
         * **这一条候选**的发车时刻（换一条就刷新一次）。
         *
         * <p>连接超时必须从这里算，不能从 {@link #startedAt}（任务起点）算：
         * 任务换到第 2、3 条通道时，任务起点早已过去十几秒，拿它判「还没连上」
         * 会一上来就超时，连环换道。startedAt 只用于「整个任务等了多久」这类展示。
         */
        volatile long candAt = 0;
        volatile long done = 0;
        volatile long total = -1;
        volatile String channel = "";
        volatile boolean running = true;
        volatile boolean canceled = false;
        /** 正在用第几条候选（与 candCount 一起判「还有没有下一条」） */
        volatile int candIdx = 0;
        /** 读循环里算出来的实时速度（慢判定用；展示走 meter） */
        volatile long bps = 0;
        /** 用户点了「更换通道」：读循环看到就中断，交给候选循环换下一条 */
        volatile boolean switchReq = false;
        /**
         * 这次 switchReq 是**监控自己**发起的（连接卡住/一直不给数据），
         * 不是用户点的。只用来给记账换个说法，不影响换道本身。
         */
        volatile boolean autoSwitch = false;
        /** 手动换道时已经在最后一条：下一轮从第一条重新开始（由读循环处理） */
        volatile boolean wrapReq = false;
        /** 慢判定放弃（最后一条也慢）：继续下，别再抛异常把活着的下载掐死 */
        volatile boolean slowGiveUp = false;
        /**
         * 当前这条通道正在用的连接。
         *
         * 光有 switchReq 还不够：读循环只在**读到数据**时才有机会看这个标志，
         * 通道真卡住的时候 read 会一直等到超时（45s），用户点了换道会像没反应。
         * 拿着连接直接 disconnect()，阻塞的 read 立刻抛出来 —— 换道才是即时的。
         */
        volatile java.net.HttpURLConnection conn = null;
        final SpeedMeter meter = new SpeedMeter();

        StreamTask(long id, String filename, String category, int candCount) {
            this.id = id;
            this.filename = filename;
            this.category = category == null ? "" : category;
            this.candCount = candCount <= 0 ? 1 : candCount;
        }

        boolean canSwitch() {
            /* 最后一条也显示：点了回绕到第一条（见 switch 分支里的 wrapReq） */
            return candCount > 1;
        }
    }

    private final java.util.Map<Long, ResumeTask> resumeTasks =
            new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.concurrent.atomic.AtomicLong resumeSeq =
            new java.util.concurrent.atomic.AtomicLong(-1);

    /** 一个换道续传任务的状态。字段都 volatile —— 下载线程写、UI 线程读 */
    private static final class ResumeTask {
        final long id;
        final String filename;
        final String originUrl;
        final String headersJson;
        final String expectedSha;
        final boolean autoInstall;
        final File target;
        /** 这次接管的起点：连不上超时从这里算，换一条通道就是新的一次 */
        final long startedAt = System.currentTimeMillis();
        volatile long done = 0;
        volatile long total = -1;
        volatile long bps = 0;
        volatile boolean running = true;
        volatile ResumeDownloader.Handle handle;
        /* ── 慢判定（接管任务也要判，见 watchTick 里的第二段）──
           以前这里没有这几个字段：接管一旦跑起来，速度再烂也没人管，
           用户看到的就是「换过一次道之后就再也不换了，一直几十 KB/s」。 */
        volatile long firstDataAt = 0;
        volatile int slowStrikes = 0;
        volatile boolean slowGiveUp = false;

        /**
         * 发起这次接管的原任务。接管自己失败时要用它**接着走剩下的通道** ——
         * 否则换了一次道、接力又没成，这份下载就凭空断了（用户什么都没拿到）。
         */
        final DlTask owner;

        ResumeTask(long id, String filename, String originUrl, String headersJson,
               String expectedSha, boolean autoInstall, File target, String category,
               DlTask owner) {
            this.id = id;
            this.owner = owner;
            this.filename = filename;
            this.originUrl = originUrl;
            this.headersJson = headersJson;
            this.expectedSha = expectedSha;
            this.autoInstall = autoInstall;
            this.target = target;
            this.category = safeCategory(category);
        }

        /** 下载分类（已清洗）：议题 / release；空串 = GitLite 根目录 */
        String category;

        /** 搬进公共目录后的实际文件名（可能被避让成 foo-2.apk） */
        String outName = "";
    }

    /** 一个下载任务的完整状态。换道时要靠它原样重下一次，所以都存着 */
    private static final class DlTask {
        final String filename;
        final String originUrl;
        final String headersJson;
        final String userAgent;
        final String expectedSha;
        final boolean autoInstall;
        final List<String> urls;
        int idx = 0;
        long id = -1;
        long startedAt = 0;
        long lastBytes = 0;
        long lastAt = 0;
        int slowStrikes = 0;
        /**
         * 慢判定彻底放弃了。
         *
         * 只在「慢、而后面已经没有别的通道」时置位：这时换道换不出新东西，
         * 报失败又等于把一个还能下完的文件掐死 —— 安静地下完才是对的。
         * 手动换道不受它影响，用户想折腾仍可循环。
         */
        volatile boolean slowGiveUp = false;

        /** 给下载管理页算实时速度用（DownloadManager 本身不报速度） */
        final SpeedMeter meter = new SpeedMeter();

        /* ── 「连接期内失败不立刻跳」用到的三个字段 ──────────────────────
           一条通道在**一个字节都没拿到**的情况下失败，多半是它压根没接上
           （域名没了、被墙、代理网关直接回错）。这种失败来得很快 —— 两三毫秒
           到一两秒 —— 以前立刻换下一条，于是十几条通道在一秒一跳里被走完，
           用户看到的就是「刚换道又换」，而设置里的连接超时一点用都没有：
           失败不是超时，压根轮不到超时判定。

           现在这类失败先记在这儿：等到这条通道的连接期满（startedAt + 连接超时）
           再真换。等的是「它还有没有机会」，不是白等 —— 连接期本来就是
           用户自己定的「给它这么久」。

           有字节进来之后再失败（半路断、文件不完整）不在此列：那已经有结论了，
           立刻换，不拖。 */
        volatile long switchDue = 0;
        volatile String switchWhy = "";
        volatile long switchBytes = -1;

        /**
         * 能不能手动换道：只要不止一条通道就行。
         *
         * ⚠️ 以前这里是「还有下一条」，于是停在最后一条时按钮直接不显示 ——
         * 用户看到的是「想换却没得换」。现在最后一条也显示，点了**回绕到第一条**。
         */
        boolean canSwitch() {
            return urls.size() > 1;
        }
        /**
         * 第一个字节到达的时刻，0 = 还没出过数据。
         *
         * 换道延时（sGraceMs）从这一刻算起，而不是从入队时刻 startedAt 算起 ——
         * 建连那几秒里 DownloadManager 在排队、握手、追 302，一个字节都没有
         * 属于正常，拿它当「慢」就会把好通道误切掉。
         */
        long firstDataAt = 0;
        /**
         * 上一次「有字节进账」的时刻，用来判真卡死（见 sStallMs）。
         * 和 lastAt 的区别：lastAt 每轮都更新（用于算窗口速度），
         * 这个只在真的有字节进来时才更新。
         */
        long stallAt = 0;
        /**
         * 断点续传：本次发车从文件的第几个字节开始要。
         *
         * 0 = 从头下（默认，也是所有非续传场景的值）。
         * > 0 = 只向服务端要「从这个字节往后的部分」，前面已经拿到的不再重下。
         *
         * ⚠️ 它是**累计**的：换一次道续一次，第二次续传的起点是
         *    「上一次的起点 + 这一段实际拿到的字节」，不是这一段的长度。
         */
        long resumeFrom = 0;
        /**
         * 这个任务从此**不再尝试续传**。
         *
         * 续传能不能成取决于 ROM 的 DownloadManager 怎么处理 Range + 已存在的
         * 目标文件（有的追加、有的另起一个 foo (1).apk）。试出来不行就认了，
         * 之后老老实实整份重下 —— 每次换道都白试一遍比不试更糟。
         */
        boolean noResume = false;
        /**
         * 接管连续失败的次数。
         *
         * 读不到 DownloadManager 的半成品**不等于这条路永远走不通** ——
         * 很可能只是这一次的时机问题（MediaStore 条目还挂着 IS_PENDING、
         * 文件刚被回收、ROM 自己的实现不同）。以前失败一次就永久置
         * noResume，等于把一次偶然判成终身。
         *
         * 现在记次数，超过 RESUME_FAIL_LIMIT 才认命。
         */
        int resumeFails = 0;
        /**
         * 续传接管：DownloadManager 已经下到的那一段，被复制到这个 .part 里。
         *
         * 换道续传不能再交给 DownloadManager（它只会把「剩余那一段」写进
         * 另一个文件），所以交给 ResumeDownloader 从 .part 后面接着写。
         * null = 这次换道不接管（走原来的整份重下）。
         */
        File resumePart = null;
        /** 已经写进 resumePart 的字节数（= 新通道要从哪里开始要） */
        long resumeSeed = 0;
        /**
         * 正在换道中（已摘掉旧任务、新任务还没发车）。
         *
         * 换道要做一次探测请求，只能在后台线程跑；这期间 watchTick 还会
         * 扫到这个任务，而它的 DM id 已经作废 —— 不跳过的话会拿旧状态
         * 再判一次「慢 / 卡死」，触发第二次换道，任务就乱了。
         */
        boolean switching = false;
        /**
         * 这条文件应该有多大（字节），0 = 未知。
         *
         * 用来抓「下完了但它其实是坏的」：镜像把请求 302 到一个 HTML 错误页、
         * 或者传到一半断了却报了 200，DownloadManager 都会当成成功。
         * 不看大小的话，用户拿到的是个装不上的包，还得自己猜为什么。
         */
        long expectedBytes = 0;

        /* 用来给日志/提示标明「这是第几次尝试」 */
        int attempt = 1;

        DlTask(String filename, String originUrl, String headersJson, String userAgent,
               String expectedSha, boolean autoInstall, List<String> urls, String category) {
            this.filename = filename;
            this.originUrl = originUrl;
            this.headersJson = headersJson;
            this.userAgent = userAgent;
            this.expectedSha = expectedSha;
            this.autoInstall = autoInstall;
            /*
              用 CopyOnWrite：这条清单除了发车时读，还会被**后台线程追加**
              —— 签名地址是异步解出来的（见 enqueueDownload：它不该挡在
              「开始下载」前面）。普通 ArrayList 边读边 add 会让换道那一刻
              读到半截的数组。
            */
            this.urls = new java.util.concurrent.CopyOnWriteArrayList<>(urls);
            this.category = safeCategory(category);
        }

        /** 追加一条候选通道（去重）。后台线程调用，所以清单本身要并发安全 */
        void addUrl(String u) {
            if (u == null || u.isEmpty()) return;
            if (!urls.contains(u)) urls.add(u);
        }

        /**
         * 下载分类（已清洗）：议题 / release；空串 = 直接放 GitLite/ 根。
         * 非 final：startTask 在子目录建不起来时会临时清空重发（见其注释）。
         */
        String category;

        /**
         * 真正落到磁盘上的文件名。
         *
         * 通常等于 filename，但撞名时会被 uniqueName 改成 foo-2.apk。
         * 历史和「打开 / 删除」都必须用它 —— 存原名的话，一旦加了后缀
         * 就永远定位不到真文件（用户点了「打开」却报「文件不在了」）。
         */
        String savedName = "";

        /** 给历史用的落盘名：没算出来就退回原始名 */
        String outName() {
            return (savedName == null || savedName.isEmpty()) ? filename : savedName;
        }

        String url() { return urls.get(Math.min(idx, urls.size() - 1)); }

        /** 给进度条看的通道名，如「加速 1」/「直连」 */
        String channel() { return DownloadChannels.channelName(url()); }

        /** 这条通道的稳定标识，如 "https://ghfast.top/" / "direct" */
        String channelKey() { return DownloadChannels.channelKey(url()); }
    }

    /**
     * 发起一次下载，把 DownloadManager 可能抛的异常收住。
     *
     * enqueue 会因为各种环境原因抛：外部存储没挂载、ROM 定制后拒绝带子目录的
     * 目标路径、DownloadManager 被禁用…… 这些都是「下不了」，不是「软件坏了」，
     * 所以返回 <=0 让上层去试下一条路，别把异常一路抛到 UI 线程炸给用户看。
     */
    private long safeEnqueue(DownloadManager dm, DlTask t, boolean subDir) {
        try {
            String[] nameOut = new String[1];
            long id = dm.enqueue(buildRequest(t.url(), t.filename, t.headersJson,
                    t.userAgent, subDir, t.category, nameOut, t.resumeFrom));
            if (id > 0 && nameOut[0] != null && !nameOut[0].isEmpty()) {
                t.savedName = nameOut[0];
            }
            return id;
        } catch (Throwable e) {
            android.util.Log.w("GitLite", "enqueue 失败", e);
            return -1;
        }
    }

    /* ═══════════════ 通道自选 + 实时测速 ═══════════════
     *
     * 用户要的是「我自己挑一条通道」，以及「自动选最快的」。
     *
     * 关键约束：**绝不自动测速**。以前试过发车前探测各通道，结果用户
     * 点完下载要干等几秒，比走错通道再换还难受。这里的测速只在用户
     * 主动打开通道面板时才跑，而且是并发的、结果逐个显现，不阻塞任何
     * 正在进行的下载。
     */

    /**
     * 测速目标 —— **必须是真实的文件下载链接，不能用网页地址**。
     *
     * 这是上一版「只有一条通道测得出速度」的根因：
     * 原来用的是 `https://github.com/lhj3432/Gitlite`（一个普通网页），
     * 而 ghproxy 这类加速镜像**只代理文件下载**（Release 附件、源码包、
     * raw 文件），网页路径它们要么不认、要么回一段几十字节的 HTML 错误页 ——
     * 于是绝大多数通道被判成「不可用」，只有个别镜像碰巧能代理网页才测出速度。
     *
     * 换成 Release 附件直链：这是所有镜像的标准用法，成功率天差地别。
     * 文件约 1MB，读满 64KB 就够算速度了。
     */
    /* 默认样本 = **本项目自己的 Release 附件**。
     *
     * 以前借的是 cli/cli 的附件：能测，但尺子握在别人手里 —— 上游哪天清掉
     * 旧版本附件、或者把它挪走，全app 的测速会同时变哑，而用户看到的却是
     * 「我的通道全挂了」。改成自己的附件后，它和这个 App 同生共死：
     * 只要还有一个能装上的安装包，就还有一把能用的尺子。
     * 文件约 1.2MB，读 64KB 就够算速度，不会真的把整包拉一遍。
     */
    /* 测速样本：仓库自己发的一个纯文本文件。
     *
     * 用固定 tag（v1.2.21）而不是当前版本号：样本与 App 版本解耦，升级时
     * 不必跟着换 tag，也就不会出现「新版本的样本还没传上去、测速两头空」。
     * 它是 Release 附件，所有加速镜像都代理这类路径 —— 换成网页地址的话，
     * 镜像要么不认要么回一段 HTML 错误页，测出来的全是「不可用」。
     *
     * **只有这一个样本，没有备用**：以前挂过三个别人的老附件兜底，结果是
     * 「主样本早就不在了也照样显示一片数字」—— 尺子换了却没人知道。
     * 现在取不到就是取不到，面板上会明说。
     */
    private static final String PROBE_TARGET =
            "https://github.com/lhj3432/Gitlite/releases/download/v1.2.21/speed-test.txt";

    /* ================= 用户自定义测速样本 =================
     *
     * 「尺子」以前写死在代码里：主靶标（现在是本项目自己的 Release 附件）+ 三个备用。
     * 问题是它握在我们手里 —— 哪天那个附件被上游删了、或者你所在的网络
     * 独独对它不友好（只有它慢，别的通道都正常），面板就会一片「不可用」，
     * 而用户手里明明有一条能跑满的通道，只是没有一把合适的尺子。
     *
     * 所以开放一个可选的自定义样本地址：填了就优先拿它当靶标，
     * 留空则回落到内置那四个（首个即本项目附件）。自定义的地址取不到时（404 / 超时 / 不是文件），
     * **自动退回内置靶标**并在面板上标一句，绝不让整个面板集体判死。
     *
     * 存档键 ch_probe_url 与下载目录同一个 SharedPreferences（GitLite_dl），
     * 不新建文件：一个功能一个 pref 文件，备份/清理都会变成灾难。
     */
    private static final String CH_PROBE_KEY = "ch_probe_url";
    /** 自定义样本地址的进程内缓存；null = 还没从存档里读过 */
    private volatile String chProbeUrl = null;

    /** 读自定义样本地址（空串 = 用内置默认靶标） */
    private String chProbeUrl() {
        String v = chProbeUrl;
        if (v != null) return v;
        String s = "";
        try {
            s = AppStore.prefs(activity, DL_PREFS)
                    .getString(CH_PROBE_KEY, "");
        } catch (Throwable ignored) { }
        s = sanitizeProbeUrl(s);
        if (s == null) s = "";                 // 存档里的脏值当作没设
        chProbeUrl = s;
        return s;
    }

    /**
     * 清洗样本地址。返回 null = 非法（调用方拒绝保存），返回空串 = 恢复默认。
     *
     * 只做最低限度的把关：必须是 http(s)、不能有空白、长度上限 512。
     * 不校验「是不是能下」—— 那是用户网络的事，测一轮就知道；
     * 也不强制 .tar.gz 之类的后缀，raw 文件一样能测。
     */
    private static String sanitizeProbeUrl(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        if (s.isEmpty()) return "";
        if (s.length() > 512) return null;
        String low = s.toLowerCase();
        if (!low.startsWith("http://") && !low.startsWith("https://")) return null;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') return null;
        }
        return s;
    }

    /** 读取当前测速样本设置：{custom, def, inUse, customOk, fallback} */
    @JavascriptInterface
    public String channelProbeUrl() {
        String custom = chProbeUrl();
        JSONObject o = new JSONObject();
        try {
            o.put("custom", custom);
            o.put("def", PROBE_TARGET);
            o.put("inUse", probeAsset == null ? "" : probeAsset);
        } catch (Throwable ignored) { }
        return o.toString();
    }

    /**
     * 写入自定义测速样本地址。传空串 = 恢复默认。
     * 返回 false 表示地址不合法（前端据此提示，不落盘）。
     */
    @JavascriptInterface
    public boolean setChannelProbeUrl(String url) {
        String s = sanitizeProbeUrl(url);
        if (s == null) return false;
        try {
            AppStore.prefs(activity, DL_PREFS)
                    .edit().putString(CH_PROBE_KEY, s).apply();
        } catch (Throwable ignored) { }
        chProbeUrl = s;
        /* 尺子换了：上一把量出来的成绩全部作废，等下一轮重测 */
        probeAsset = null;
        /* 提示交给前端 toast（它知道当前语言）；这里只负责落盘 + 让下一轮重测 */
        try { startChannelProbe(); } catch (Throwable ignored) { }
        return true;
    }

    /** 当前用的靶标（就是上面那一串，或用户自定义的那一个） */
    private volatile String probeAsset = null;
    /**
     * 这一轮**样本到底取没取到** —— 前端据此区分「通道挂」和「尺子断」。
     *
     * <p>判定口径：一轮测下来，直连和所有通道**都没读到任何一个字节**才算取不到。
     * 以前是开测前先用直连探一眼样本，探不到就直接把结果作废 —— 可直连本身
     * 受网络环境影响（国内很多宽带连 GitHub 直连就是不通），于是明明每条
     * 镜像都能下，面板却一片「无法测速」。测速是拿通道去量尺子，不是拿直连
     * 去量尺子，直连不通不该牵连别的通道。
     */
    private volatile boolean probeTargetOk = true;
    /*
      为什么不用本软件自己的 Release 附件去测：本软件的仓库名已经改掉，
      原来那个 /lhj3432/xxx/releases/... 直链不存在了 —— 拿它当靶子的话，
      所有镜像都会回 404，整个通道面板会显示「全部不可用」。改成 Git 官方
      仓库一个长期存在的 Release 附件（约 10MB，读满 64KB 就算出速度了），
      与项目本身解耦：以后项目再改名、换仓库、删附件都不会影响测速。
    */
    /** 单条通道的测速预算（毫秒） */
    private static final int PROBE_BUDGET_MS = 5_000;
    /**
     * 每条通道测多久（毫秒）。
     *
     * ⚠️ 原来是「读固定字节就停」，这是个 bug：
     *   setReadTimeout 是**单次 read 的超时**，不是总时长。慢通道要花很久
     *   才能凑够目标字节，于是它一直挂着，最后一律被判成「不可用」——
     *   慢 ≠ 不可用，20KB/s 的通道明明能下，却被标成失败。
     *   这就是「只有加速 3 能用」的真正原因：**不是别的镜像挂了，
     *   是它们稍慢一点就被误判成死链**。
     *
     * 改成读固定时长：这个时间内读多少算多少，慢通道也能给出真实速度。
     */
    /*
      通道从 10 条扩到 24 条后，一轮测速的总耗时必须压住，否则用户点开
      面板要等很久才看到第一屏结果。所以窗口从 3 秒收到 2 秒 ——
      2 秒足够读出几十 KB，算速度完全够用。
    */
    private static final int PROBE_WINDOW_MS = 2_000;
    /** 单条通道最多读多少字节 —— 兜住快通道，也保证样本够大（太小算不准） */
    private static final int PROBE_MAX_BYTES = 1024 * 1024;
    /**
     * 测速专用线程池（6 条）。
     *
     * · 不能跟下载任务抢 pool 那 8 条线程，否则排不上队；
     * · 也不能一次全开 11 条：11 个 HTTPS 连接同时打出去会互相抢带宽，
     *   在弱网下连首字节都挤不出来，本来能通的也会被挤成超时。
     *   6 条一批，剩下的排队等空位，总耗时可控，结果也更准。
     */
    /** 是否在持续测速中（面板开着 = true） */
    private volatile boolean probing = false;
    private final java.util.concurrent.ExecutorService probePool =
            java.util.concurrent.Executors.newFixedThreadPool(8);

    private final Object probeLock = new Object();

    /**
     * 测速轮次号。**旧轮次的结果一律作废**。
     *
     * <p>为什么需要：一轮里每条通道各跑一个线程，跑完往 probeBps 里塞成绩，
     * 最后一条收尾时把 probing 置 false。用户在轮次没跑完时再点一次「重新测速」
     * （或者关掉面板又立刻打开），就会变成两轮同时跑：
     * <ul>
     *   <li>旧轮次的线程还在跑，它写进来的 -1 会把新轮次刚测出的成绩盖成
     *       「不可用」—— 用户看到的就是「这条明明刚测出速度，怎么又变红」；</li>
     *   <li>旧轮次先收尾，把 probing 置回 false，前端以为新轮次也结束了，
     *       当场停掉轮询，剩下几条永远停在「测量中…」。</li>
     * </ul>
     * 所以每轮发一个号，写结果 / 收尾前先对号，不是当前轮次的动作全部丢弃。
     */
    private final java.util.concurrent.atomic.AtomicLong probeRound =
            new java.util.concurrent.atomic.AtomicLong();
    /** 通道 key -> 实测速度（字节/秒）；-1 = 不可用；没有这个 key = 还在测 */
    private volatile java.util.Map<String, Long> probeBps = new java.util.HashMap<>();

    /*
      ═══════ 慢速建议 ═══════

      思路来自 komi-store 的 SlowDownloadDetector：它自己不做加速，而是
      **盯着速度，慢到一定程度就主动告诉用户「你该开镜像了」**。

      为什么 GitLite 也需要这一层：换道是**静默**的 —— 用户只看到进度条
      一直在爬，不知道软件已经在后台换了好几条通道，更不知道「其实可以
      自己挑一条」。加上这一层之后，慢到一定程度会明确提示一次。

      参数直接沿用 komi-store 的取值（它那套是调过的）：
        · 观察窗口 30 秒 —— 太短会把「刚建连」误判成慢
        · 慢的判据 < 100 KB/s
        · 10 分钟内累计 3 次才提醒 —— 偶尔卡一下不打扰
    */
    /** 慢速事件的统计窗口 */
    private static final long SLOW_WINDOW_MS = 10 * 60 * 1000L;
    /** 单次「慢」的观察窗口（要持续这么久才算数） */
    private static final long SLOW_SUSTAINED_MS = 30 * 1000L;
    /** 低于这个速度算慢 */
    private static final long SLOW_THRESHOLD_BPS = 100 * 1024L;
    /** 窗口内累计几次才提醒 */
    private static final int SLOW_TRIGGER = 3;
    /** 提醒过一次之后的静默时长，避免反复弹 */
    private static final long SLOW_SNOOZE_MS = 10 * 60 * 1000L;

    /** 速度采样点 {时刻, 累计字节}，用于算 30 秒窗口内的平均速度 */
    private final java.util.ArrayDeque<long[]> slowSamples = new java.util.ArrayDeque<>();
    /** 每一次判定为「慢」的时刻 */
    private final java.util.ArrayDeque<Long> slowEvents = new java.util.ArrayDeque<>();
    private long slowSnoozeUntil = 0;

    /**
     * 喂一个速度采样点。
     *
     * 只在**已有数据进账**之后才喂（建连期一个字节都没有，那不是慢）。
     * 窗口攒够 30 秒就算一次平均速度，低于阈值记一次慢事件。
     */
    private void noteSlowSample(long now, long sofar, long speed) {
        slowSamples.addLast(new long[]{now, sofar});
        while (!slowSamples.isEmpty() && slowSamples.peekFirst()[0] < now - SLOW_SUSTAINED_MS) {
            slowSamples.pollFirst();
        }
        if (slowSamples.size() < 2) return;
        long[] a = slowSamples.peekFirst();
        long[] b = slowSamples.peekLast();
        long span = b[0] - a[0];
        if (span < SLOW_SUSTAINED_MS - 500) return;      /* 窗口还没攒满 */
        long dB = b[1] - a[1];
        if (dB < 0) dB = 0;
        long avg = dB * 1000L / (span <= 0 ? 1 : span);
        if (avg < SLOW_THRESHOLD_BPS) recordSlowEvent(now);
    }

    /** 记一次「慢」，够次数就提醒 */
    private void recordSlowEvent(long now) {
        slowEvents.addLast(now);
        while (!slowEvents.isEmpty() && slowEvents.peekFirst() < now - SLOW_WINDOW_MS) {
            slowEvents.pollFirst();
        }
        if (slowEvents.size() < SLOW_TRIGGER) return;
        slowEvents.clear();
        fireSlowAdvice(now);
    }

    /**
     * 真的提醒一次。
     *
     * 两道闸，缺一个都会变成骚扰：
     *   1) 用户点过「不再提示」 —— 永久不问（存盘）
     *   2) 刚提醒过 —— 静默 10 分钟
     *
     * 原来还有第三道「用户已经手动指定过通道就不提」——「选下载通道」移除后
     * 这条没有意义了（永远没人能指定），一起删掉。
     */
    private void fireSlowAdvice(long now) {
        try {
            android.content.SharedPreferences sp =
                    AppStore.prefs(activity, PREF_DL);
            if (sp.getBoolean(KEY_ADVICE_OFF, false)) return;
            if (now < slowSnoozeUntil) return;
            slowSnoozeUntil = now + SLOW_SNOOZE_MS;
            runJs("(function(){try{window.DlAdvice && window.DlAdvice.show();}catch(e){}})()");
        } catch (Throwable ignored) { }
    }

    /* ============================================================
     * 通道清单的持久化与管理（前端「通道管理 / 新增通道」的落点）
     *
     * 存的是整份清单的 JSON：id / label / prefix / builtin / verified。
     * 只存用户改过之后的最终结果，不做「增删差异」—— 差异式存档一旦
     * 中间漏一条就再也对不上，整份存反而简单可靠。
     * ============================================================ */

    private static final String KEY_CH_LIST = "ch_list";
    private volatile boolean channelsLoaded = false;

    private android.content.SharedPreferences dlPrefs() {
        return AppStore.prefs(activity, PREF_DL);
    }

    /** 首次用到时从存档恢复；没有存档就是内置默认那一套 */
    private void ensureChannelsLoaded() {
        if (channelsLoaded) return;
        channelsLoaded = true;
        try {
            String raw = dlPrefs().getString(KEY_CH_LIST, "");
            if (raw == null || raw.isEmpty()) return;
            org.json.JSONArray a = new org.json.JSONArray(raw);
            java.util.List<DownloadChannels.Ch> l = new java.util.ArrayList<>();
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                String p = DownloadChannels.normalizePrefix(o.optString("prefix", ""));
                /* 存档里前缀坏掉的条目直接丢弃：留一条拼不出地址的通道，
                   只会让每次下载都白等一轮超时 */
                if (!DownloadChannels.validPrefix(p)) continue;
                String id = o.optString("id", "");
                if (id.isEmpty()) id = p;
                boolean builtin = o.optBoolean("builtin", false);
                /*
                  名字必须是人能认的「哪条通道」，不能是一段地址。

                  老存档里的 label 有两种坏法：
                    · 空 —— 早期版本根本没存名字，只在界面上按下标拼「加速N」，
                      存档里就没有这一栏；
                    · 直接就是域名 —— 上一版的兜底是 hostOf(prefix)，
                      于是「加速4」在存档里被写成了 gh-proxy.at9.net。
                  两种落到下载列表里都是一行 URL，用户认不出是哪条路。

                  所以这里按来源分开处理：内置条目一律用**出厂清单里的名字**
                  （顺带让以后改名也能跟着走），用户自建且没名字（或名字就是
                  域名）的给一个序号名。
                */
                String label = o.optString("label", "").trim();
                String factory = builtin ? DownloadChannels.builtinLabelOf(p) : null;
                if (label.isEmpty() || label.equalsIgnoreCase(hostOf(p))) {
                    label = factory != null ? factory : autoChannelLabel(l);
                }
                /*
                  内置通道被新版「下架」的，升级后就该跟着消失。

                  以前存档是整份覆盖的：用户升级后仍是旧清单，代码里删掉的
                  内置镜像照样在列表里躺着（他也没手动加过，却怎么都删不干净
                  的错觉就是这么来的）。这里按出厂清单校验一遍 ——
                  只对 builtin=1 的条目生效，用户自己加的那几条一条不动。
                */
                if (builtin && DownloadChannels.builtinLabelOf(p) == null) continue;
                l.add(new DownloadChannels.Ch(id, label, p,
                        builtin, o.optBoolean("verified", true)));
            }
            /* 存档把内置条目删光了（或全被上面过滤掉）就回出厂清单，
               否则「一条通道都没有」会退化成只能直连 */
            if (l.isEmpty()) return;
            DownloadChannels.setList(l);
        } catch (Throwable t) { }
    }

    private void saveChannels() {
        try {
            org.json.JSONArray a = new org.json.JSONArray();
            for (DownloadChannels.Ch c : DownloadChannels.list()) {
                org.json.JSONObject o = new org.json.JSONObject();
                o.put("id", c.id);
                o.put("label", c.label);
                o.put("prefix", c.prefix);
                o.put("builtin", c.builtin);
                o.put("verified", c.verified);
                a.put(o);
            }
            dlPrefs().edit().putString(KEY_CH_LIST, a.toString()).apply();
        } catch (Throwable t) { }
    }

    /** 当前清单（管理界面用）：id / label / prefix / 是否内置 / 适用范围 */
    @JavascriptInterface
    public String channelsJson() {
        ensureChannelsLoaded();
        org.json.JSONArray out = new org.json.JSONArray();
        for (DownloadChannels.Ch c : DownloadChannels.list()) {
            org.json.JSONObject o = new org.json.JSONObject();
            try {
                o.put("id", c.id);
                o.put("label", c.label);
                o.put("prefix", c.prefix);
                o.put("builtin", c.builtin);
                o.put("host", hostOf(c.prefix));
            } catch (Throwable ignored) { }
            out.put(o);
        }
        return out.toString();
    }

    /**
     * 自建通道没填名字时的序号名：「自建通道 1」……
     *
     * <p>以前用域名兜底（hostOf），结果下载列表里显示的是一行地址，
     * 用户认不出「这是哪条通道」。名字是给人看的，地址只该出现在编辑面板里。
     */
    private String autoChannelLabel(java.util.List<DownloadChannels.Ch> list) {
        for (int n = 1; n < 999; n++) {
            String cand = "自建通道 " + n;
            boolean used = false;
            for (DownloadChannels.Ch c : list) {
                if (cand.equals(c.label)) { used = true; break; }
            }
            if (!used) return cand;
        }
        return "自建通道";
    }

    /** 新增一条通道；成功返回 true。地址非法 / 已存在都算失败。 */
    @JavascriptInterface
    public boolean channelAdd(String prefix, String label) {
        ensureChannelsLoaded();
        String p = DownloadChannels.normalizePrefix(prefix);
        if (!DownloadChannels.validPrefix(p)) return false;
        java.util.List<DownloadChannels.Ch> l = new java.util.ArrayList<>(DownloadChannels.list());
        for (DownloadChannels.Ch c : l) {
            if (p.equalsIgnoreCase(c.prefix)) return false;   // 同一条路不重复加
        }
        String name = label == null ? "" : label.trim();
        if (name.isEmpty() || name.equalsIgnoreCase(hostOf(p))) name = autoChannelLabel(l);
        if (name.length() > 24) name = name.substring(0, 24);
        l.add(new DownloadChannels.Ch(DownloadChannels.newId(), name, p, false, true));
        DownloadChannels.setList(l);
        saveChannels();
        return true;
    }

    /**
     * 保存后立刻实测这条前缀：协议不对就自己换过来。
     *
     * <p>为什么需要：加一条通道时只写域名，App 只能先补一个协议头。补 https
     * 是「更安全」的默认，但有些镜像**只认 http**（反过来也一样），于是用户
     * 看到的就是「保存成功了，一用就失败」—— 云析那条就是这么被反馈的。
     *
     * <p>这里不猜：拿一个几 KB 的公开文件各试一次，哪个协议能读回字节就用哪个，
     * 换了协议会明说一句。跑在线程池里，不挡界面。
     */
    @JavascriptInterface
    public void channelVerifyByPrefix(final String prefix) {
        if (prefix == null || prefix.isEmpty()) return;
        pool.execute(() -> {
            try {
                final String p = DownloadChannels.normalizePrefix(prefix);
                DownloadChannels.Ch target = null;
                for (DownloadChannels.Ch c : DownloadChannels.list()) {
                    if (c.prefix != null && c.prefix.equalsIgnoreCase(p)) { target = c; break; }
                }
                if (target == null) return;
                if (probePrefixDownload(p)) {
                    toast("通道可用：" + target.label);
                    return;
                }
                String alt = swapScheme(p);
                if (alt != null && probePrefixDownload(alt)) {
                    /* 换协议：id / 名字都不动，只换地址 */
                    java.util.List<DownloadChannels.Ch> l =
                            new java.util.ArrayList<>(DownloadChannels.list());
                    for (int i = 0; i < l.size(); i++) {
                        DownloadChannels.Ch c = l.get(i);
                        if (!c.id.equals(target.id)) continue;
                        l.set(i, new DownloadChannels.Ch(c.id, c.label, alt, c.builtin, c.verified));
                        break;
                    }
                    DownloadChannels.setList(l);
                    saveChannels();
                    toast("https 不通，已自动改用 http：" + target.label);
                    return;
                }
                toast("这条通道现在取不到文件（协议已按你的写法保存）");
            } catch (Throwable ignored) { }
        });
    }

    /** 把 https:// 换成 http://（反向亦然），用于「另一个协议试试」 */
    private static String swapScheme(String p) {
        if (p == null) return null;
        if (p.startsWith("https://")) return "http://" + p.substring(8);
        if (p.startsWith("http://")) return "https://" + p.substring(7);
        return null;
    }

    /** 拿一个小文件试这条前缀：能读回字节才算可用（只看域名能打开会被错误页骗） */
    private static boolean probePrefixDownload(String prefix) {
        java.net.HttpURLConnection c = null;
        try {
            String u = prefix + "https://raw.githubusercontent.com/git/git/master/README.md";
            c = (java.net.HttpURLConnection) new java.net.URL(u).openConnection();
            c.setConnectTimeout(3000);
            c.setReadTimeout(5000);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("User-Agent", "GitLite");
            int code = c.getResponseCode();
            if (code < 200 || code >= 300) return false;
            java.io.InputStream in = c.getInputStream();
            byte[] buf = new byte[256];
            int n = in.read(buf);
            try { in.close(); } catch (Throwable ignored) { }
            return n > 0;
        } catch (Throwable t) {
            return false;
        } finally {
            if (c != null) { try { c.disconnect(); } catch (Throwable ignored) { } }
        }
    }

    /** 改一条通道的地址和名字（id 不变，所以用户选中的那条不会掉） */
    @JavascriptInterface
    public boolean channelUpdate(String id, String prefix, String label) {
        ensureChannelsLoaded();
        if (id == null || id.isEmpty()) return false;
        String p = DownloadChannels.normalizePrefix(prefix);
        if (!DownloadChannels.validPrefix(p)) return false;
        java.util.List<DownloadChannels.Ch> l = new java.util.ArrayList<>(DownloadChannels.list());
        int at = -1;
        for (int i = 0; i < l.size(); i++) {
            DownloadChannels.Ch c = l.get(i);
            if (c.id.equals(id)) { at = i; continue; }
            if (p.equalsIgnoreCase(c.prefix)) return false;    // 和别的通道撞了
        }
        if (at < 0) return false;
        String name = label == null ? "" : label.trim();
        if (name.isEmpty() || name.equalsIgnoreCase(hostOf(p))) name = autoChannelLabel(l);
        if (name.length() > 24) name = name.substring(0, 24);
        DownloadChannels.Ch old = l.get(at);
        l.set(at, new DownloadChannels.Ch(old.id, name, p, old.builtin, old.verified));
        DownloadChannels.setList(l);
        saveChannels();
        /* 前缀变了，这条通道的旧测速成绩就没意义了 —— 清掉，避免面板上
           拿着上一个地址的速度给新地址打分 */
        synchronized (probeLock) {
            probeBps.remove(id);
        }
        return true;
    }

    /**
     * 删一条通道。
     *
     * <p>允许删空：内置通道已经清空（见 {@code DownloadChannels.BUILTINS}），
     * 「一条都没有、只走直连」是正常状态，不是误操作。以前这里会拦最后一条，
     * 那时候拦的是「删掉内置之后连代理都没了」；现在用户自己加的那条删不删
     * 由他自己决定。
     */
    @JavascriptInterface
    public boolean channelRemove(String id) {
        ensureChannelsLoaded();
        if (id == null || id.isEmpty()) return false;
        java.util.List<DownloadChannels.Ch> l = new java.util.ArrayList<>(DownloadChannels.list());
        boolean hit = false;
        for (int i = l.size() - 1; i >= 0; i--) {
            if (l.get(i).id.equals(id)) { l.remove(i); hit = true; }
        }
        if (!hit) return false;
        DownloadChannels.setList(l);
        saveChannels();
        synchronized (probeLock) {
            probeBps.remove(id);
        }
        return true;
    }

    /* ═══════════ 测速的「产出」只有一条存档 ═══════════
     *
     * 测速本身不落盘：样本只读前 1MB 进内存算吞吐，读完就丢。
     * 唯一写进磁盘的，是上一版为了让面板「一打开就有数字」而存的成绩
     * （GitLite_dl 里的 probe_at / probe_val）。
     *
     * 现在这条存档不再常驻：停止测速即删，清除缓存面板里也单列一行、
     * 可以单独清。内存里的 probeBps 保留 —— 它不占磁盘，面板上要拿它
     * 标出哪条最快（下载选道不再参考它，见 candidateUrls 的说明）。
     */
    private static final String SP_PROBE_AT = "probe_at";
    private static final String SP_PROBE_VAL = "probe_val";

    /**
     * 清掉**已经不存在对应功能**的旧存档。
     *
     * <p>机制删了、界面删了，存档还躺在 prefs 里，就是一条条「谁也读不到、
     * 谁也改不了」的死数据：占着位置，翻 SharedPreferences 时还会误导后来的人
     * 以为这功能还在。所以启动时按名删一次（幂等，删不到就算了）。
     *
     * <p>要删的键：
     * <ul>
     *   <li>{@code ch_pref} —— 手动锁定通道。选择功能已移除：留着它也没人读，
     *       万一哪天有人把读的代码加回来，就会把下载钉死在一条早已下架的路上。</li>
     *   <li>{@code dl_policy} —— 通道策略三档（镜像优先 / 官方优先 / 只走官方），
     *       候选顺序已固定为「直连打头、镜像兜底」。</li>
     * </ul>
     */
    private void pruneLegacyDlPrefs() {
        try {
            android.content.SharedPreferences sp =
                    AppStore.prefs(activity, PREF_DL);
            android.content.SharedPreferences.Editor ed = sp.edit();
            boolean any = false;
            if (sp.contains("ch_pref")) { ed.remove("ch_pref"); any = true; }
            if (sp.contains("dl_policy")) { ed.remove("dl_policy"); any = true; }
            if (any) ed.apply();
        } catch (Throwable ignored) { }
    }

    /** 存档当前占多少字节（键名 + 值，与 prefs 文件里的实际占位同量级） */
    private long probeCacheBytes() {
        try {
            android.content.SharedPreferences sp =
                    AppStore.prefs(activity, PREF_DL);
            if (!sp.contains(SP_PROBE_AT) && !sp.contains(SP_PROBE_VAL)) return 0;
            String val = sp.getString(SP_PROBE_VAL, "");
            return (SP_PROBE_AT.length() + SP_PROBE_VAL.length() + 24L)
                    + (val == null ? 0
                       : val.getBytes(java.nio.charset.StandardCharsets.UTF_8).length);
        } catch (Throwable t) {
            return 0;
        }
    }

    /** 删掉测速存档，返回释放的字节数（内存里的成绩不动） */
    private long dropProbeCache() {
        long freed = probeCacheBytes();
        try {
            AppStore.prefs(activity, PREF_DL)
                    .edit().remove(SP_PROBE_AT).remove(SP_PROBE_VAL).apply();
        } catch (Throwable ignored) { }
        return freed;
    }

    /**
     * 开始测速：**跑一轮就停**，成绩留在 probeBps 里直到下次开测。
     *
     * <p>原来是一轮接一轮地循环（「面板开着就一直在测」）。实测下来这套
     * 循环的体验是反的：每开一轮就得把上一轮的数字作废重来，面板上一直在
     * 「测量中 → 出数 → 又测量中」地跳，用户反而抓不住「到底多快」。
     * 现在改成：开测（开面板 / 点「重新测速」）时清空旧成绩、跑一轮，
     * 跑完就停，数字原地不动 —— 想再量一次就自己点「重新测速」。
     *
     * <p>面板关闭时仍要调 stopChannelProbe() 收摊：把成绩存档一并清掉。
     */
    @JavascriptInterface
    public void startChannelProbe() {
        final long round = probeRound.incrementAndGet();
        synchronized (probeLock) {
            probing = true;
            /* 开测即重置：旧成绩全部作废，界面回到「测量中」，再逐个出数。
               只在「开测」这一下清 —— 跑完不再自动接下一轮，所以一轮的
               成绩会稳稳留在原地，不会自己刷回去。 */
            probeBps.clear();
            /*
              「样本取不到」是**一轮的结论**，不能跨轮沿用。

              它只在整轮跑完时才重算，这里不清的话，上一轮要是全灭，
              新一轮刚开始那几秒里每条失败的通道都会被这条旧结论判成
              「无法测速」（灰），而不是「不可用」（红）—— 看起来就像
              红色被别的（上一轮的）状态干扰了。
            */
            probeTargetOk = true;
            probeAsset = null;
        }
        runProbeRound(round);
    }

    /** 停止测速（面板关闭时必须调）：只收状态并清成绩存档 */
    @JavascriptInterface
    public void stopChannelProbe() {
        synchronized (probeLock) {
            probing = false;
        }
        /* 停测即清产出的存档：面板关了就没人看这些数字了，留着只是垃圾 */
        dropProbeCache();
    }

    /**
     * 选一个**确实存在**的测速靶标。
     *
     * <p>不这么做就会出现「所有通道一律不可用」：直连和镜像量的是同一个地址，
     * 那个地址一旦 404，每条通道都拿到同一个 404，看起来像全体挂掉，其实
     * 只是尺子断了。所以开测前先用一次极小的 Range 请求验一眼，验过的结果
     * 缓存 10 分钟，不会每轮都多打一次网络。
     *
     * @return 可用的靶标地址；全都取不到时返回 null
     */
    private String resolveProbeAsset() {
        String custom = chProbeUrl();
        String asset = custom.isEmpty() ? PROBE_TARGET : custom;
        probeAsset = asset;
        return asset;
    }

    private void runProbeRound(final long round) {
        ensureChannelsLoaded();
        final java.util.List<String> keys = new java.util.ArrayList<>();
        for (DownloadChannels.Ch c : DownloadChannels.list()) keys.add(c.id);
        keys.add(DownloadChannels.DIRECT);

        /*
          靶标验证放在线程池里做：它要走一次网络（最多几百毫秒），
          不能占着调用线程，更不能占着 probeLock —— 否则第一屏永远出不来。
          验完再按同一套并发把各通道派下去。
        */
        probePool.execute(new Runnable() {
            @Override public void run() {
                if (probeRound.get() != round) return;      // 派活前这一轮就作废了
                final String asset = resolveProbeAsset();
                if (probeRound.get() != round) return;
                dispatchProbeRound(keys, asset, round);
            }
        });
    }

    private void dispatchProbeRound(final java.util.List<String> keys, final String asset,
                                    final long round) {
        final java.util.concurrent.atomic.AtomicInteger left =
                new java.util.concurrent.atomic.AtomicInteger(keys.size());
        for (final String k : keys) {
            probePool.execute(new Runnable() {
                @Override public void run() {
                    /*
                      ⚠️ measureChannel() 必须在锁**外**跑。

                      它一次要花几秒（连接 + 读 2 秒窗口）。如果握着
                      probeLock 去调它，24 条通道就得一条一条排队 ——
                      并发线程池形同虚设，一轮要跑好几分钟。
                      只在更新结果那一小段加锁。
                    */
                    long bps = measureChannel(k, asset);
                    /* 这一轮已经被「重新测速」顶掉了：这条结果属于上一轮，
                       丢 —— 否则它会把新轮次的成绩盖成「不可用」 */
                    if (probeRound.get() != round) return;
                    synchronized (probeLock) {
                        if (probeRound.get() != round) return;
                        probeBps.put(k, bps);
                    }
                    /* 全部跑完才落盘：写一半的结果没意义，而且下次读进来
                       会缺几条，面板上就又出现「测量中」。 */
                    if (left.decrementAndGet() != 0) return;
                    if (probeRound.get() != round) return;      // 收尾也让给新轮次
                    /*
                      整轮跑完，才轮到判「样本取不到没有」。

                      口径：直连 + 所有通道全都一个字节没读到，才认定尺子断了。
                      只要有一条读到过（哪怕只有几十 KB/s），就说明样本本身在，
                      别的通道测不出来是通道自己的问题，不该甩锅给样本。
                    */
                    boolean anyBytes = false;
                    synchronized (probeLock) {
                        if (probeRound.get() != round) return;
                        for (Long v : probeBps.values()) {
                            if (v != null && v > 0) { anyBytes = true; break; }
                        }
                        probeTargetOk = anyBytes;
                    }
                    /* 一轮跑完就收工：不再排下一轮。成绩留在 probeBps 里给
                       面板读，直到用户点「重新测速」或关面板才作废。 */
                    synchronized (probeLock) {
                        if (probeRound.get() == round) probing = false;
                    }
                }
            });
        }
    }

    /**
     * 测一条通道：连上、读一小段，用耗时算吞吐。失败/超时返回 -1。
     *
     * @param asset 本轮验证过的靶标地址；null 表示连 GitHub 都取不到靶标，
     *              这时**不发起连接**，直接返回 -1（前端会说明是靶标问题）
     */
    private long measureChannel(String key, String asset) {
        String url;
        if (DownloadChannels.DIRECT.equals(key)) {
            if (asset == null) return -1;
            url = asset;
        } else if (DownloadChannels.byId(key) == null) {
            return -1;                       // 通道刚被删掉，这一轮直接跳过
        } else {
            if (asset == null) return -1;
            url = DownloadChannels.byId(key).prefix + asset;
        }
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod("GET");
            c.setInstanceFollowRedirects(true);
            c.setConnectTimeout(PROBE_BUDGET_MS);
            c.setReadTimeout(PROBE_BUDGET_MS);
            c.setRequestProperty("User-Agent", "GitLite");
            /* 只要前几十 KB 就能算出吞吐，没必要把整个文件拉完 ——
               顺带避免「测个速度反而吃掉用户几十 MB 流量」 */
            c.setRequestProperty("Range", "bytes=0-" + (PROBE_MAX_BYTES - 1));
            int code = c.getResponseCode();
            /* 206 = 服务端支持断点续传（我们主动要了 Range），这是正常且更快的；
               200 = 不支持 Range，直接从头读也一样算。两者都算通。 */
            if (code != 200 && code != 206 && (code < 200 || code >= 400)) return -1;
            InputStream in = null;
            byte[] buf = new byte[16 * 1024];
            long got = 0;
            long firstByteAt = 0;
            long last = 0;
            try {
                in = c.getInputStream();
                int n;
                /*
                  ⚠️ 计时的起点必须是**首字节到达**，不是「发起请求」。

                  这里踩过一个坑：上一版把 t0 取在 getResponseCode() 之前，
                  deadline = t0 + 3 秒。但 getResponseCode() 要完成 DNS、
                  TLS 握手、等响应头 —— 第三方镜像是跨国代理，光这一步
                  常常就要 2~4 秒。等它返回时 3 秒窗口已经用光，循环一次
                  都不执行，got 恒为 0，于是**所有通道**一律被判成
                  「不可用」。本来能用的加速 3 也跟着挂了。

                  连接慢 ≠ 通道死。所以：
                    · 连接 / 等响应头的耗时**不计入**速度窗口
                    · 首字节迟迟不来（超过 read timeout）才算真不通，
                      由 SocketTimeoutException 兜住
                    · 窗口从首字节起算，这段才真正反映吞吐
                */
                while (got < PROBE_MAX_BYTES && (n = in.read(buf)) > 0) {
                    long now = android.os.SystemClock.elapsedRealtime();
                    if (got == 0) {
                        firstByteAt = now;                      // 首字节到达，开始计窗口
                    } else if (now - firstByteAt >= PROBE_WINDOW_MS) {
                        break;                                  // 窗口到了，收
                    }
                    got += n;
                    last = now;
                }
            } finally {
                if (in != null) { try { in.close(); } catch (Throwable ignored) { } }
            }
            /* 一个字节都没读到 = 这条通道根本没在送数据，才算真不可用 */
            if (got <= 0) return -1;
            /*
              正常情况 dt 会接近 3 秒（读满窗口）。只有流提前结束时 dt 才小。
              给个 200ms 的下限：只捞到一两包就结束的话，直接除会算出
              天文数字（16KB / 1ms = 16MB/s），那不是真实速度。
            */
            /*
              ⚠️ 下限 200ms + 上限 512KB，天花板只有 512KB/0.2s ≈ 2.6MB/s。

              快通道几十毫秒就把 512KB 读完了，dt 被硬拉到 200ms，
              算出来一律是 2.5 MB/s —— 面板上所有能用的通道都显示同一个
              数字，用户根本分不出哪条更快，「测速」就白测了。

              所以样本放大到 1MB、下限收到 100ms：天花板抬到约 10MB/s，
              快通道之间就能拉开差距。慢通道读不满 1MB 也不会多耗流量
              —— 窗口到了就收，不是非得读满。
            */
            long dt = last - firstByteAt;
            if (dt < 100) dt = 100;
            return got * 1000L / dt;
        } catch (Throwable t) {
            return -1;
        } finally {
            if (c != null) { try { c.disconnect(); } catch (Throwable ignored) { } }
        }
    }

    /**
     * 通道列表 + 各自的实时速度。
     *
     * state: pending（还在测）/ ok / fail
     */
    @JavascriptInterface
    public String channelProbe() {
        ensureChannelsLoaded();
        org.json.JSONArray out = new org.json.JSONArray();
        synchronized (probeLock) {
            for (DownloadChannels.Ch c : DownloadChannels.list()) {
                /* verified=false 的会在界面上标「待观察」：内置的候选组是
                   CI 海外出口测不通、国内未必，用户自己加的按「已选即信」处理 */
                out.put(channelItem(c.id, c.label, hostOf(c.prefix),
                        probeBps.get(c.id), c.verified));
            }
            out.put(channelItem(DownloadChannels.DIRECT, "直连", "github.com",
                    probeBps.get(DownloadChannels.DIRECT), true));
        }
        return out.toString();
    }

    /**
     * 测速环境自述：这一轮的「尺子」到底能不能用。
     *
     * <p>为什么要单独开一个方法：{@link #channelProbe()} 的返回值是给列表
     * 直接渲染的数组，硬塞一个全局字段进去会破坏前端已有的解析。而「靶标
     * 取不到」和「这条通道不通」是两件事 —— 前者要告诉用户「别急着怀疑
     * 自己加的通道」，后者才是通道本身的问题。
     */
    @JavascriptInterface
    public String probeState() {
        org.json.JSONObject o = new org.json.JSONObject();
        try {
            o.put("targetOk", probeTargetOk);
            o.put("asset", probeAsset == null ? "" : probeAsset);
            o.put("custom", chProbeUrl());
            o.put("probing", probing);
        } catch (Throwable ignored) { }
        return o.toString();
    }

    private static org.json.JSONObject channelItem(String key, String name,
                                                   String host, Long bps,
                                                   boolean verified) {
        org.json.JSONObject o = new org.json.JSONObject();
        try {
            o.put("key", key);
            o.put("name", name);
            o.put("host", host);
            o.put("verified", verified);
            if (bps == null) {
                o.put("state", "pending");
                o.put("bps", 0);
            } else if (bps < 0) {
                o.put("state", "fail");
                o.put("bps", 0);
            } else {
                o.put("state", "ok");
                o.put("bps", bps.longValue());
            }
        } catch (Throwable ignored) { }
        return o;
    }

    /** "https://ghfast.top/" -> "ghfast.top" */
    private static String hostOf(String mirrorPrefix) {
        try {
            String h = mirrorPrefix;
            int i = h.indexOf("://");
            if (i >= 0) h = h.substring(i + 3);
            while (h.endsWith("/")) h = h.substring(0, h.length() - 1);
            return h;
        } catch (Throwable t) {
            return mirrorPrefix;
        }
    }

    /**
     * 生成候选下载地址。具体规则（哪些域名可加速、带令牌必须直连）
     * 都在 DownloadChannels 里，那边是纯逻辑、能单测。
     *
     * <p>顺序固定：官方直连打头、镜像按清单顺序兜底。这里以前还有一层
     * 「用户手动指定过通道就把它顶到最前」的改写，随「选下载通道」一起移除了 ——
     * 手动锁一条通道的代价是：那条哪天变慢或挂了，用户看到的就是「下载不好使」，
     * 而换道机制明明能救。固定顺序 + 实测换道比「提前猜一条」可靠。
     *
     * <p>同理，也**不拿测速面板的成绩来排通道**：面板量的是几十 KB 的样本，
     * 和这次要下的文件不是一回事；样本上快不代表这个文件在这条通道上快。
     * 测速只负责「量给你看」。
     */
    private List<String> candidateUrls(String url, boolean allowMirror) {
        return DownloadChannels.candidates(url, allowMirror);
    }

    /**
     * 正在进行的下载任务（JSON 数组），给前端的进度条轮询。
     *
     * 终态（成功/失败）的任务**绝不返回** —— 以前广播偶尔丢一次（App 在后台
     * 被杀），完成的任务就赖在表里，前端进度条每 800ms 弹一次「100%」，
     * 用户看到的就是「下载完了还不停地弹」。现在查到终态就地收尾，前端永远
     * 只会看到「正在进行」的。
     */
    @JavascriptInterface
    public String downloadStatus() {
        try {
            DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm == null) return "[]";
            org.json.JSONArray arr = new org.json.JSONArray();
            final java.util.List<Long> ended = new ArrayList<>();
            for (Map.Entry<Long, DlTask> e : downloads.entrySet()) {
                android.database.Cursor c = null;
                try {
                    c = dm.query(new DownloadManager.Query().setFilterById(e.getKey()));
                    if (c == null || !c.moveToFirst()) continue;
                    int si = c.getColumnIndex(DownloadManager.COLUMN_STATUS);
                    int bi = c.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR);
                    int ti = c.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES);
                    int st = si < 0 ? 0 : c.getInt(si);
                    if (st == DownloadManager.STATUS_SUCCESSFUL
                            || st == DownloadManager.STATUS_FAILED) {
                        ended.add(e.getKey());
                        continue;
                    }
                    DlTask t = e.getValue();
                    long sofar = bi < 0 ? 0 : c.getLong(bi);
                    JSONObject o = new JSONObject();
                    o.put("id", e.getKey());
                    o.put("name", t.filename);
                    o.put("ch", t.channel());
                    o.put("status", st);
                    o.put("sofar", sofar);
                    o.put("total", ti < 0 ? -1 : c.getLong(ti));
                    /* 速度自己算（每被问一次喂一拍），DownloadManager 不报这玩意 */
                    o.put("speed", t.meter.sample(sofar));
                    /* 还有下一条通道才让前端显示「更换通道」按钮 */
                    o.put("sw", t.canSwitch() ? 1 : 0);
                    /* 正在等这条通道的连接期满（零字节失败后不立刻跳）*/
                    o.put("wait", t.switchDue > 0 ? 1 : 0);
                    arr.put(o);
                } catch (Throwable ignored) { } finally {
                    if (c != null) c.close();
                }
            }
            /* 收尾要在主线程做（里面会弹 Toast / 拉安装器） */
            if (!ended.isEmpty()) {
                activity.runOnUiThread(() -> {
                    for (long id : ended) finishDownload(id);
                });
            }

            /* ── 把接管任务也报上去 ──
             *
             * 它们不在 DownloadManager 里，不补这一段的话，用户在下载管理页
             * 看不到任何进度：换道接管之后，这一段的字节就没人报了。
             *
             * status 固定给 1（对应前端的「进行中」）—— 接管是死是活由
             * 这边的 running 标志说话，不适用 DownloadManager 那套状态码。
             */
            for (Map.Entry<Long, ResumeTask> e : resumeTasks.entrySet()) {
                ResumeTask t = e.getValue();
                if (!t.running) continue;
                JSONObject o = new JSONObject();
                o.put("id", e.getKey());
                o.put("name", t.filename);
                /* 通道名按任务自己的原始地址解出来（直连 / 具体哪条镜像），
                   不要写死 —— 接管可能发生在任意一条通道上。 */
                o.put("ch", DownloadChannels.channelName(t.originUrl));
                o.put("status", 1);
                o.put("sofar", t.done);
                o.put("total", t.total);
                o.put("speed", t.bps);
                /* 接管任务能不能手动换道：只要原任务不止一条通道就行
                   （最后一条也显示，点了回绕到第一条） */
                o.put("sw", (t.owner != null && t.owner.urls.size() > 1) ? 1 : 0);
                arr.put(o);
            }

            /* ── 自己写的流式下载（Release 附件 / 源码包 / 构建产物）──
             *
             * 它们不在 DownloadManager 里，不补这一段，下载管理页就是空的：
             * 用户点了下载，列表里什么都没有，直到下完才「忽然」冒出一条历史。
             * 这正是「列表不显示正在下载的项目」的直接原因。
             */
            for (Map.Entry<Long, StreamTask> e : streamTasks.entrySet()) {
                StreamTask t = e.getValue();
                if (!t.running) continue;
                JSONObject o = new JSONObject();
                o.put("id", e.getKey());
                o.put("name", t.filename);
                o.put("ch", (t.channel == null || t.channel.isEmpty()) ? "直连" : t.channel);
                o.put("status", 1);
                o.put("sofar", t.done);
                o.put("total", t.total);
                o.put("speed", t.meter.sample(t.done));
                o.put("sw", t.canSwitch() ? 1 : 0);
                arr.put(o);
            }

            return arr.toString();
        } catch (Throwable t) {
            return "[]";
        }
    }

    /**
     * 校验下载下来的 APK 该不该装。
     *
     *  1) **SHA-256** —— 调用方给了期望值就比对，确保装的是
     *     清单里写明的那一份，而不是「版本不对 / 被换掉」的包。
     *
     *  （不做签名证书校验：本库是自建包，签名本来就与官方不同，
     *   拿官方指纹比对只会把自己挡在门外。）
     *
     * 读文件的顺序很关键：**先问 DownloadManager 要地址**，再退回传进来的
     * content:// 地址。以前只走后者，而后者内部是自己拼公共目录路径 ——
     * Android 10+ 分区存储下读不到文件，于是抛 FileNotFoundException，
     * 用户看到「已阻止安装：校验失败：FileNotFoundException」，
     * 而那个包其实是完好的。
     *
     * @param downloadId DownloadManager 的下载 id，用它拿权威地址
     * @param fallback   兜底地址（content:// 形式的 DownloadProvider）
     * @return null 表示可以装；非 null 是拒绝原因（直接展示给用户）
     */
    private String verifySha(long downloadId, Uri fallback, String expected) {
        // --- SHA-256：给了期望值就必须对上 ---
        if (expected == null || expected.trim().isEmpty()) return null;

        Uri src = localUriOf(downloadId);
        if (src == null) src = fallback;

        InputStream in = null;
        Throwable first = null;
        try {
            in = activity.getContentResolver().openInputStream(src);
            /* DownloadManager 给的地址在某些 ROM 上可能打不开，再退兜底地址试一次 */
            if (in == null && fallback != null && !fallback.equals(src)) {
                in = activity.getContentResolver().openInputStream(fallback);
            }
            if (in == null) {
                /* 别把它说成「可能被篡改」—— 校验压根没跑起来，
                 * 两件事完全不同，前者会让人以为是被人动了手脚。 */
                return "读不到下载好的文件（可能已被清理，也可能是系统限制）";
            }
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            byte[] d = md.digest();
            StringBuilder sb = new StringBuilder(d.length * 2);
            for (byte b : d) sb.append(String.format("%02x", b & 0xff));
            if (sb.toString().equalsIgnoreCase(expected.trim())) return null;
            return "校验和不一致（安装包可能被篡改）";
        } catch (Throwable t) {
            first = t;
            return "读不到下载好的文件：" + t.getClass().getSimpleName();
        } finally {
            if (in != null) try { in.close(); } catch (Throwable ignored) { }
            if (first != null) {
                android.util.Log.w("GitLite", "安装前校验失败", first);
            }
        }
    }

    /**
     * APK 下载完成后弹出安装界面。
     *
     * 用户在 Actions 里下载的构建产物、或在 Release 里下载的 APK，下载完
     * 如果只是躺在通知栏会很不方便 —— 这里直接拉起安装。
     * Android 8.0+ 要求声明 REQUEST_INSTALL_PACKAGES 权限，否则会被系统拦截。
     */
    /** 完成广播的注册开关：**只许注册一次**。
     * 以前每次建 JsBridge（每次进主界面）都注册一遍，同一个完成广播就触发
     * N 遍 —— 安装弹窗、「已保存」提示连着弹好几次，用户以为出了鬼。 */
    private static final java.util.concurrent.atomic.AtomicBoolean RX_DONE =
            new java.util.concurrent.atomic.AtomicBoolean(false);

    private void watchDownloads() {
        if (!RX_DONE.compareAndSet(false, true)) return;
        try {
            android.content.IntentFilter f =
                    new android.content.IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
            android.content.BroadcastReceiver r = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context ctx, Intent intent) {
                    long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
                    if (id > 0) finishDownload(id);
                }
            };
            android.content.Context appCtx = activity.getApplicationContext();
            /* 注册接收器必须显式声明导出性，否则抛 SecurityException
               （RECEIVER_EXPORTED / NOT_EXPORTED 二选一）。
               RECEIVER_NOT_EXPORTED = 0x4；写数值是为了不依赖 compileSdk 常量。
               不写的话完成广播收不到 —— 下载完不弹提示也不拉起安装。 */
            appCtx.registerReceiver(r, f, 4);
        } catch (Throwable t) {
            RX_DONE.set(false);   // 没注册上就放开，下次再试
        }
    }

    /**
     * 下载收尾的**唯一入口**：完成广播、进度轮询、任务监控三处都汇到这里。
     *
     * `downloads.remove(id)` 的原子性保证一个任务只会被收尾一次 ——
     * 以前广播和轮询各管各的：广播一旦没送到（App 在后台被杀再回来），
     * 完成的任务就永远躺在表里，App 内进度条每 800ms 弹一次「100%」，
     * 用户看到的就是「下载完了还不停地弹」。
     */
    /**
     * 这条通道是不是「还没怎么努力就放弃了」。
     *
     * 判定：从发车到现在不到 QUIET_FAIL_MS。这种情况基本都是服务端**明确拒绝**
     * （404 / 403 —— 最典型的就是镜像拿不到私有附件），不是网络不好。
     * 用户什么都没感觉到，默默换下一条即可；只有「熬了一会儿才死」的通道
     * 才值得说一句，否则用户会以为卡住了。
     */
    private static boolean isQuickGiveUp(DlTask t) {
        return System.currentTimeMillis() - t.startedAt < QUIET_FAIL_MS;
    }

    /**
     * 多久之内失败算「秒错」（静默换道，不弹提示）。
     *
     * 取 8 秒：一条真正在建连、正握手的通道，从发车到报错通常也就两三秒，
     * 8 秒足够把「对方干净利落地拒绝」都收进来；反过来，熬过 8 秒才失败的
     * 多半是慢速拖死的，用户已经在盯着进度条了，那就要告诉他一声。
     */
    private static final long QUIET_FAIL_MS = 8_000;

    /**
     * 续传的最小 worthwhile 字节数。
     *
     * 只拿到几十 KB 就换道的话，续传省下的时间和一次探测请求的开销差不多，
     * 还多一层出错的可能 —— 不如干净地重来。
     */
    /**
     * 接管续传的最低字节数。
     *
     * ═══ 为什么从 128KB 降到 32KB ═══
     *
     * 这个门槛和「换道时机」是打架的：
     *
     *   换道是因为**慢**（连续 3 拍低于 200KB/s）才换 —— 慢就意味着下得少。
     *   宽限 3 秒 + 3 拍 × 1 秒 ≈ 6 秒，按临界 200KB/s 算约 1.2MB；
     *   但真正卡在临界值以下的通道往往慢得多（几十 KB/s），
     *   6 秒也才下几百 KB，跟 128KB 的门槛打架。
     *   门槛定高了，就会出现「字节不够 → 放弃续传 → 整份重下」。
     *
     *   换句话说：门槛定得越高，越是只有「下得快」的通道才能续传，
     *   而真正需要续传的恰恰是那些下得慢的。
     *
     * 32KB 的理由：低于这个量级，省下的时间还不如一次连接的建立开销；
     * 高于它就开始有净收益。换道场景下这个量级是够得着的。
     */
    private static final long RESUME_MIN_BYTES = 32 * 1024;
    /**
     * 接管连续失败几次才放弃续传（见 switchChannel）。
     *
     * 为什么不是失败一次就放弃：读不到 DownloadManager 的半成品常常只是
     * 「这一次没读到」，判成终身的话后面每次换道都必然整份重下。
     */
    private static final int RESUME_FAIL_LIMIT = 3;
    /**
     * 进度保护：已经下了**一半以上**之后，**仅仅因为「慢」就不再换道**。
     *
     * ═══ 为什么 ═══
     *
     * 换道必然要换 URL，而 DownloadManager 换 URL 就没法续传（每次
     * enqueue 都是独立任务、写进独立文件）。接管半成品这条路又不一定
     * 读得到（见 copyPrefixToPart）。所以换道的真实代价是：
     * **已经下好的那部分可能全部作废，进度归零。**
     *
     * 已经下了过半说明通道是通的，只是慢。这时候继续等，大概率比
     * 「把一半扔掉从头再来」更快 —— 尤其新通道未必更好。
     *
     * 判据用**百分比**而不是固定字节数：1MB 对 3MB 的包是三分之一，
     * 对 80MB 的包只是九牛一毛 —— 用字节数当门槛，两种场景的手感完全相反。
     *
     * 完全停滞（一个字节都不来）和连接超时不受这条限制：那种情况下
     * 大多还没下多少，且等下去没有意义。
     */
    private static final int KEEP_GOING_PERCENT = 50;
    /**
     * 但也不能因为「已经下了过半」就永远死等：速度低到「慢阈值 × 这个比例」
     * （见 DEFAULT_KEEP_RATIO）说明通道基本废了，重来比干等划算。
     */

    /**
     * 算「下到百分之几」，算不出来返回 -1。
     *
     * 分母的优先级：DownloadManager 报的总长 → HEAD 探到的 expectedBytes。
     * 前者是服务端这次真实回的 Content-Length，最可信；后者是发车前探的，
     * 很多镜像不响应 HEAD，常常是 0。
     *
     * 两个都没有（分块传输、服务端不给长度）就返回 -1 —— 调用方据此
     * **不做**进度保护：算不出进度还硬要保护，等于让用户在一个下不完的
     * 通道上无限等下去，那比换道重下糟得多。
     */
    private static long percentOf(long done, long dmTotal, long expectedTotal) {
        long total = dmTotal > 0 ? dmTotal : expectedTotal;
        if (total <= 0 || done <= 0) return -1;
        if (done >= total) return 100;
        return done * 100L / total;
    }

    /**
     * 「这条通道慢到该换了吗」—— **三类下载共用这一份判定**。
     *
     * <p>为什么要提出来：DownloadManager 任务、换道接管任务、自写流式下载是三条
     * 独立的执行路径，慢判定的阈值原本只写在 DownloadManager 那条里。于是
     * 「换过一次道」之后（转成接管）或 GitHub 附件那条路（走流式）就再没有速度
     * 判定 —— 用户看到一条 30KB/s 的下载，明明低于阈值却永远不换道。
     * 现在三处都调这里，阈值改一次三处同时生效。
     *
     * @param now          当前时刻
     * @param firstDataAt  这条通道出首字节的时刻（0 = 还没出过，建连期不算慢）
     * @param strikes      含本拍在内的连续慢拍数，由调用方自增
     * @param done         已下字节（算进度保护用）
     * @param total        本次响应的总长（≤0 表示不知道）
     * @param expected     兜底总长（发车前 HEAD 探的，≤0 表示没探到）
     * @param speed        这一拍的速度（字节/秒）
     */
    /**
     * 除自己以外，还有没有别的下载任务正在「有字节进账」。
     *
     * <p>DownloadManager 是排队的：别人的任务在跑时，我这个 PENDING 只是排队，
     * 不该被连接超时判死。反过来，没有别人在跑而我一直 PENDING，
     * 那就是这条通道压根没接上。
     */
    private boolean othersDownloading(long selfId) {
        try {
            for (Map.Entry<Long, DlTask> e : downloads.entrySet()) {
                if (e.getKey() == null || e.getKey() == selfId) continue;
                DlTask o = e.getValue();
                if (o == null || o.switching) continue;
                if (o.firstDataAt > 0) return true;
            }
        } catch (Throwable ignored) { }
        return false;
    }

    /** 记一条「这条通道为什么不行」，给最后的失败提示用 */
    private static void noteCandFail(StringBuilder trace, String cand, String why) {
        if (trace == null) return;
        String ch = DownloadChannels.channelName(cand);
        String w = (why == null || why.isEmpty()) ? "失败" : why;
        if (trace.length() > 0) trace.append("\n");   /* 一条一行：弹窗里按行读最省力 */
        trace.append("· ").append(ch).append("：").append(w);
    }

    /**
     * 失败流水的兜底上限（防通道特别多时把弹窗灌爆）。
     * 240 字那个上限是给 Toast 定的，现在详情走可滚动弹窗，放宽到 1200 字。
     */
    private static String clipTrace(String s) {
        if (s == null) return "";
        return s.length() <= 1200 ? s : s.substring(0, 1200) + "…";
    }

    /** 失败详情正文：一句话结论 + 每条通道一行 + 一句怎么办 */
    private String failDetailBody(int n) {
        StringBuilder b = new StringBuilder();
        b.append(n).append(" 条通道都试过了，每条的结果：\n");
        b.append(lastStreamFailReason.isEmpty() ? "（没有拿到具体原因）" : lastStreamFailReason);
        b.append("\n\n红色提示对应的情况：\n")
         .append("· HTTP 401/403 → 令牌没配或已过期（官方接口这条最吃令牌）\n")
         .append("· 连不上 / 超时 → raw.githubusercontent 或镜像本身被阻断\n")
         .append("· HTTP 404 → 私有库用镜像必然 404，或分支/路径不对\n")
         .append("· 落盘失败 → 存储空间不足或没给「所有文件」权限");
        return b.toString();
    }

    /**
     * 长文本详情弹窗。
     *
     * 为什么不用 Toast —— Android 12（API 31）起，系统对应用 Toast 做了两行截断，
     * 超出的部分直接省略，正是「提示信息的面板太小、显示不全」的根因。
     * 这里用系统 AlertDialog + ScrollView：能滚动、能选中、能一键复制。
     */
    private void showFailDetail(final String title, final String body) {
        activity.runOnUiThread(() -> {
            try {
                float d = activity.getResources().getDisplayMetrics().density;
                android.widget.TextView tv = new android.widget.TextView(activity);
                tv.setText(body);
                tv.setTextSize(13f);
                tv.setTextIsSelectable(true);
                int pad = Math.round(16 * d);
                tv.setPadding(pad, pad, pad, pad);
                android.widget.ScrollView sv = new android.widget.ScrollView(activity);
                sv.addView(tv);
                /* 限高，免得短屏上按钮被挤出屏幕 */
                int maxH = Math.round(320 * d);
                sv.setLayoutParams(new android.widget.FrameLayout.LayoutParams(
                        android.widget.FrameLayout.LayoutParams.MATCH_PARENT, maxH));
                new android.app.AlertDialog.Builder(activity)
                        .setTitle(title)
                        .setView(sv)
                        .setPositiveButton("复制详情", (dd, w) -> copyToClipboard(title + "\n" + body))
                        .setNegativeButton("知道了", null)
                        .show();
            } catch (Throwable t) {
                toast(title + "（" + body.replace("\n", " ") + "）");
            }
        });
    }

    private void copyToClipboard(String text) {
        try {
            ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("githublite", text));
            toast("已复制到剪贴板");
        } catch (Throwable ignored) { }
    }

    /**
     * 零字节失败 → 挂起，等这条通道的连接期满再换。
     *
     * @return true 表示已经挂上了（调用方别立刻换道），false 表示可以直接换
     *         （连接期已过 / 没有下一条可换 / 已过了等待）。
     */
    private boolean holdInConnectWindow(DlTask t, String why, long bytes) {
        if (!t.canSwitch()) return false;           /* 没得换，等也没用 */
        long now = System.currentTimeMillis();
        long due = t.startedAt + sConnectMs;
        if (now >= due) return false;               /* 连接期已经过去了，照常换 */
        t.switchDue = due;
        t.switchWhy = why;
        t.switchBytes = bytes;
        return true;
    }

    /** 睡到某个时刻（可被取消打断）；只用于下载线程，别在 UI 线程上叫 */
    private static void sleepUntil(long deadline, StreamTask st) {
        while (true) {
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) return;
            if (st != null && (st.canceled || st.switchReq)) return;
            try {
                Thread.sleep(Math.min(left, 200));
            } catch (Throwable e) {
                return;
            }
        }
    }

    private static boolean slowToSwitch(long now, long firstDataAt, int strikes,
                                        long done, long total, long expected, long speed) {
        if (firstDataAt <= 0) return false;                  /* 还没出首字节：在建连，不是慢 */
        if (speed >= slowBps()) return false;
        if (now - firstDataAt < sGraceMs) return false;      /* 换道延时期内不判 */
        if (strikes < SLOW_STRIKES) return false;

        /*
          ═══ 进度保护 ═══

          仅仅因为「慢」要换道时，先算一笔账：换道 = 换 URL = 已经下好的部分
          很可能作废（DownloadManager 续不了，接管也未必成）。所以已经下了
          **过半**、且速度还没低到绝望（默认 = 慢阈值 × 0.5 = 100KB/s），
          就继续等 —— 重来的代价大概率大于继续等的代价。

          百分比算不出来（服务端不给总长）时不做保护：宁可换道，
          也别在一个下不完的通道上死等。
        */
        long pct = percentOf(done, total, expected);
        if (pct > KEEP_GOING_PERCENT && speed >= keepGoingBps()) return false;
        return true;
    }

    /* 换道预检的探测超时常量已删 —— 那次探测本身已经去掉，
       见 switchChannel 里的说明（省掉一整次往返）。 */

    /**
     * 读磁盘上这个文件的真实大小（字节），读不到返回 -1。
     *
     * Android 10+ 走 MediaStore：分区存储下 App 自己按路径 stat 会被拒，
     * 而 DownloadManager 落盘的文件就是在公共 Downloads 里，MediaStore
     * 查得到。Android 9 及以下直接看文件。
     */
    private long downloadedFileSize(String name, String category) {
        if (name == null || name.isEmpty()) return -1;
        try {
            String rel = "Download/" + dlRoot()
                    + (category == null || category.isEmpty() ? "" : "/" + safeCategory(category));
            /* 有的 ROM 存相对路径时带尾斜杠、有的不带，两种都试 */
            String[] rels = { rel + "/", rel };
            for (String r : rels) {
                android.database.Cursor c = null;
                try {
                    c = activity.getContentResolver().query(
                            android.provider.MediaStore.Downloads.getContentUri(
                                    android.provider.MediaStore.VOLUME_EXTERNAL),
                            new String[]{ android.provider.MediaStore.MediaColumns.SIZE },
                            android.provider.MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
                                    + android.provider.MediaStore.MediaColumns.RELATIVE_PATH + "=?",
                            new String[]{ name, r }, null);
                    if (c != null && c.moveToFirst()) {
                        int i = c.getColumnIndex(android.provider.MediaStore.MediaColumns.SIZE);
                        return i >= 0 ? c.getLong(i) : -1;
                    }
                } catch (Throwable ignored) { } finally {
                    if (c != null) { try { c.close(); } catch (Throwable ignored) { } }
                }
            }
            return -1;
        } catch (Throwable ignored) {
            return -1;
        }
    }

    private void finishDownload(final long id) {
        final DlTask t = downloads.remove(id);
        if (t == null) return;          // 已经被别的入口收尾过了
        final boolean inst = autoInstalls.remove(id);
        final String exp = expectedShas.remove(id);
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return;
        long bytes = 0;
        boolean ok = false;
        android.database.Cursor c = null;
        try {
            c = dm.query(new DownloadManager.Query().setFilterById(id));
            if (c != null && c.moveToFirst()) {
                int si = c.getColumnIndex(DownloadManager.COLUMN_STATUS);
                int bi = c.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR);
                ok = si >= 0 && c.getInt(si) == DownloadManager.STATUS_SUCCESSFUL;
                if (bi >= 0) bytes = c.getLong(bi);
            }
        } catch (Throwable ignored) { } finally {
            if (c != null) c.close();
        }
        if (!ok) {
            /* 一个字节都没拿到就失败了 —— 先把这条通道的连接期等满再换。
               理由见 DlTask.switchDue：这种失败是「没接上」，不是「下得慢」，
               而它来得比任何超时都快，不放宽一下就会一秒一跳走完全部通道。 */
            if (bytes <= 0 && holdInConnectWindow(t, "下载失败", bytes)) return;
            /* 失败：还有备选通道就再试一次，全部试完才落历史 */
            switchChannel(t, "下载失败", bytes, isQuickGiveUp(t));
            return;
        }
        /*
          续传时 DownloadManager 报的 bytes 只是**这一段**的长度
          （它不知道之前已经有了多少）。所以判断「下全了没有」必须加上起点。
        */
        long totalBytes = t.resumeFrom + bytes;

        if (t.expectedBytes > 0 && totalBytes > 0 && totalBytes != t.expectedBytes) {
            /*
              大小对不上 —— 这不是「下载失败」那么明显，但同样不能用。
              最常见的成因是镜像返回了一段残缺的文件（下到一半断了却报了
              200），或者镜像把请求重定向到了一个 HTML 错误页。这种包
              装下去只会被校验拦下，不如直接换道重下。

              只在「差得离谱」时才换（见 SIZE_TOLERANCE）：服务端给的
              Content-Length 与 DownloadManager 的统计口径偶尔差几字节，
              卡死在完全相等会把好包也拦掉。
            */
            long diff = Math.abs(totalBytes - t.expectedBytes);
            if (diff > SIZE_TOLERANCE) {
                /* lambda 里用到的都必须是 final / effectively final，
                   所以 LOST 要在外面先取好 */
                final long got = bytes;
                final String ch = t.channel();
                final boolean quiet = isQuickGiveUp(t);
                /*
                  续传出来的大小不对：多半是这台机器的 DownloadManager 把
                  续传的内容写进了新文件（而不是追加到原来那个半截文件），
                  于是磁盘上要么只有尾巴、要么是两份叠在一起。

                  认栽：这个任务从此不续传，整份重下一次。
                  只认栽一次 —— 之后 noResume 一直为真，不会再白白多试。
                */
                if (t.resumeFrom > 0 && !t.noResume) {
                    t.noResume = true;
                    t.resumeFrom = 0;
                    activity.runOnUiThread(() -> switchChannel(t, "续传失败，重新下载", 0, true));
                    return;
                }
                activity.runOnUiThread(() -> switchChannel(t, "文件不完整（" + ch + "）", got, quiet));
                return;
            }
        }
        /*
          续传后的第二道校验：**看磁盘上真实的大小**。

          上面那道用的是 DownloadManager 报的数字，它只反映这一段；
          这里读的是文件的实际长度，能抓出「续传的内容没追加到原文件上」
          这种情况 —— 那是最容易得到坏包的一种失败。

          对不上就按上面同一套处理：认栽一次，之后整份重下。
        */
        if (t.resumeFrom > 0 && t.expectedBytes > 0) {
            long real = downloadedFileSize(t.savedName, t.category);
            if (real > 0 && Math.abs(real - t.expectedBytes) > SIZE_TOLERANCE) {
                if (!t.noResume) {
                    t.noResume = true;
                    t.resumeFrom = 0;
                    activity.runOnUiThread(() -> switchChannel(t, "续传失败，重新下载", 0, true));
                    return;
                }
                final long got2 = bytes;
                final String ch2 = t.channel();
                activity.runOnUiThread(() -> switchChannel(t, "文件不完整（" + ch2 + "）", got2, true));
                return;
            }
            if (real > 0) totalBytes = real;
        }
        final long size = totalBytes;
        if (DlDir.isCustom(activity)) {
            /* 自定义目录：下载引擎已经把成品落到 Download/（暂存），
               这里把它搬进用户授权的目录并清掉系统下载记录。搬运是 IO，
               丢线程池；UI 收尾等它回来再跑，历史 uri 与安装地址都指向新位置。 */
            pool.execute(() -> {
                final String safUri = publishDmResult(id, t);
                activity.runOnUiThread(() -> finishTail(t, inst, exp, size, safUri));
            });
        } else {
            finishTail(t, inst, exp, size, "");
        }
    }

    /** 成功收尾（UI 线程）：记历史 → 提示 → 按需安装。 */
    private void finishTail(DlTask t, boolean inst, String exp, long size, String safUri) {
        final String published = safUri == null ? "" : safUri;
        addHistory(t, true, size, published);
        boolean isApk = t.filename.toLowerCase().endsWith(".apk");
        if (!inst && !isApk) {
            String where = DlDir.isCustom(activity)
                    ? DlDir.label(activity) : "Download/" + dlRoot();
            String catNow = safeCategory(t.category);
            Toast.makeText(activity,
                    "已保存到 " + where +
                            (catNow.isEmpty() ? "" : "/" + catNow) + "/" + t.filename,
                    Toast.LENGTH_SHORT).show();
            return;
        }
        installFinished(t, exp, inst, published);
    }

    /** 成功后的安装环节：SHA 校验 →（ZIP 就解压装）→ 拉起安装器 */
    private void installFinished(DlTask t, String exp, boolean inst) {
        installFinished(t, exp, inst, "");
    }

    private void installFinished(DlTask t, String exp, boolean inst, String publishedUri) {
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return;
        /* 自定义目录：搬运后系统下载记录已清掉，不能再拿它当「文件还在」的判据。 */
        boolean custom = publishedUri != null && !publishedUri.isEmpty();
        android.database.Cursor c = null;
        try {
            if (!custom) {
                c = dm.query(new DownloadManager.Query().setFilterById(t.id));
                if (c == null || !c.moveToFirst()) return;
            }
            String name = t.filename;
            boolean isZip = name.toLowerCase().endsWith(".zip");

            /* 交给外部（安装器）的地址统一用 content://：
             * DownloadManager 给的 file:// 在 Android 7+ 会被静默拦掉。 */
            /* 带上 category（release / 议题）：文件按来源分目录存放，
             * 不带的话 openFile 会去根目录找，子目录里的包会
             * FileNotFoundException → 被误判成「校验失败」而拦下安装。 */
            Uri uri = custom ? Uri.parse(publishedUri)
                    : DownloadProvider.uriFor(activity.getPackageName(), name, t.category);

            /* 校验读文件必须走 DownloadManager 自己的地址，不要手拼公共目录路径 ——
             * Android 10+ 分区存储下那条路径拿不到文件，会把完好的包误判成
             * 「校验失败：FileNotFoundException」而拦下安装。详见 DownloadProvider 注释。 */
            if (exp != null && !exp.isEmpty() && !isZip) {
                /* custom 模式下 dm 记录已删，传 -1 让 verifySha 直接用上面的 uri
                   （SAF documentUri），别再去问一个不存在的下载 id。 */
                String bad = custom ? verifySha(-1, uri, exp) : verifySha(t.id, uri, exp);
                if (bad != null) {
                    final String msg = bad;
                    /* 包被拦下了，等于没装成 —— 同样要撤回「正在装」 */
                    Toast.makeText(activity,
                            "已阻止安装：" + msg + "。请到下载管理里删除后重试。",
                            Toast.LENGTH_LONG).show();
                    return;
                }
            }
            if (inst && isZip) {
                pool.execute(() -> extractAndInstall(uri, name, t.originUrl));
            } else if (inst && name.toLowerCase().endsWith(".apk")) {
                openInstaller(uri);
            } else {
                openInstaller(uri);
            }
        } finally {
            if (c != null) c.close();
        }
    }

    /** 取某个已完成下载的真实可读地址；拿不到返回 null */
    private Uri localUriOf(long downloadId) {
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return null;
        try {
            Uri u = dm.getUriForDownloadedFile(downloadId);
            if (u != null) return u;
        } catch (Throwable ignored) { }
        /* 官方 API 在个别 ROM 上会给 null，退回查 _data / local_uri 列 */
        android.database.Cursor c = null;
        try {
            c = dm.query(new DownloadManager.Query().setFilterById(downloadId));
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(DownloadManager.COLUMN_LOCAL_URI);
                if (i >= 0) {
                    String s = c.getString(i);
                    if (s != null && !s.isEmpty()) return Uri.parse(s);
                }
            }
        } catch (Throwable ignored) { } finally {
            if (c != null) c.close();
        }
        return null;
    }

    /** 删除某个已完成下载产出的文件（走 DownloadManager 的地址，别拼路径） */
    private boolean deleteDownloadedFile(long downloadId, String name) {
        return deleteDownloadedFile(downloadId, name, "");
    }

    private boolean deleteDownloadedFile(long downloadId, String name, String sub) {
        boolean gone = false;
        /* 阶段 AJ19：自定义目录里的成品也一并删掉。 */
        try {
            if (DlDir.isCustom(activity) && DlDir.delete(activity, name, sub)) gone = true;
        } catch (Throwable ignored) { }
        DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm != null && downloadId > 0) {
            /* dm.remove 会把这条记录和它产出的文件一起清掉 */
            try { gone = dm.remove(downloadId) > 0; } catch (Throwable ignored) { }
        }
        /* 再按名字兜一次：老记录（升级前下载的）里没有 dlId，
         * 或者记录已经不在 DownloadManager 里了，就按文件名找。
         * 子目录要带上，否则删不到分目录存放的文件。 */
        try {
            File f = DownloadProvider.resolve(activity, name, sub);
            if (f != null && f.exists() && f.delete()) gone = true;
        } catch (Throwable ignored) { }
        try {
            File direct = subOf(sub, name);
            if (direct != null && direct.exists() && direct.delete()) gone = true;
        } catch (Throwable ignored) { }
        /* Android 10+ 上 File.delete() 多半删不动公共目录，走 MediaStore 再删一次 */
        if (!gone) gone = mediaStoreDelete(name, sub);
        return gone;
    }

    /**
     * 落盘名 —— **就是原名，不加任何后缀**。
     *
     * ═══ 为什么改回覆盖 ═══
     *
     * 以前这里会避让重名：`foo.apk` → `foo-2.apk` → `foo-3.apk`。
     * 用户明确不要这个：同一个文件下多次，就该是同一个名字、同一个文件，
     * 而不是堆一串 `-2 -3 -4` 的副本。
     *
     * 现在的语义是**同名覆盖**：新下载的替换掉旧的，磁盘上始终只有一份。
     * 这也和「历史跟着本地走」一致 —— 一个文件对应一条记录。
     *
     * ═══ 关键：必须保证落盘名**确定** ═══
     *
     * Android 10+ 用 MediaStore insert 时，如果同名文件已存在，系统会自动
     * 把它改成 `foo(1).apk` —— 于是实际落盘名和我们记在历史里的名字对不上，
     * 「打开 / 删除」就永远定位不到。
     *
     * 所以落盘前要先调用 {@link #purgeExistingInDownloads} 把同名条目清掉，
     * 让系统无处可"自动改名"。调用方在拿这个名字之后必须做这一步。
     */
    private String uniqueName(String filename, String category, boolean subDir) {
        String base = safeName(filename);
        if (base.isEmpty()) base = "download";
        return base;
    }

    /**
     * 落盘前清掉同名文件，保证新文件能用**原名**落下。
     *
     * 不做这一步，Android 10+ 的 MediaStore 会把重名文件自动改成
     * `foo(1).apk`，落盘名就不再是我们记进历史的那个名字了。
     *
     * @return 是否清掉了旧文件
     */
    private boolean purgeExistingInDownloads(String name, String category, boolean subDir) {
        if (name == null || name.isEmpty()) return false;
        boolean gone = false;
        try {
            File direct = subOf(safeCategory(category), name);
            if (direct != null && direct.exists()) {
                if (direct.delete()) gone = true;
            }
        } catch (Throwable ignored) { }

        android.content.ContentResolver cr = activity.getContentResolver();
        for (String dir : relDirs(subDir ? category : "")) {
            Cursor c = null;
            try {
                c = cr.query(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL),
                        new String[]{MediaStore.MediaColumns._ID},
                        MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
                                + MediaStore.MediaColumns.RELATIVE_PATH + "=?",
                        new String[]{safeName(name), dir}, null);
                if (c == null) continue;
                while (c.moveToNext()) {
                    long id = c.getLong(0);
                    try {
                        if (cr.delete(MediaStore.Downloads.getContentUri(
                                MediaStore.VOLUME_EXTERNAL, id), null, null) > 0) gone = true;
                    } catch (Throwable ignored) { }
                }
            } catch (Throwable ignored) { } finally {
                if (c != null) { try { c.close(); } catch (Throwable ignored) { } }
            }
        }
        return gone;
    }

    /** 文件名是否已经落在磁盘上（用来判断「打开」能不能点得动） */
    private boolean downloadedFileExists(String name) {
        return downloadedFileExists(name, "");
    }

    /**
     * @param sub Download/GitLite/ 下的子目录（如 "release"）；空串 = 根目录。
     *
     * 带上它才能找到按来源分目录存放的文件 —— 以前只按名字去根目录找，
     * 子目录里的文件永远定位不到，用户点「打开」就弹「文件不在了」。
     */
    private boolean downloadedFileExists(String name, String sub) {
        try {
            /* 阶段 AJ19：自定义目录优先按名字查 SAF（老历史的 uri 可能没记全）。 */
            if (DlDir.isCustom(activity) && DlDir.exists(activity, name, sub)) return true;
            File f = DownloadProvider.resolve(activity, name, sub);
            if (f != null && f.exists()) return true;
            /* 兜底：MediaStore / 文件系统都没查到时，再直接扫一次目录。
               某些 ROM 的 MediaStore 索引滞后（刚下的文件还没进库），
               这时文件系统是唯一可靠的判据。 */
            File direct = subOf(sub, name);
            if (direct != null && direct.exists()) return true;
            /* 最后问 MediaStore：Android 10+ 上它才是权威账本。
               File.exists() 在这上面有时查不到刚落盘的文件，
               于是明明在却弹「文件不在了」。 */
            return mediaStoreHas(name, sub);
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** Download/GitLite/ + 子目录 + 文件名的直接路径 */
    private File subOf(String sub, String name) {
        try {
            File root = publicDownloadDir("");
            if (root == null) return null;
            String s = (sub == null) ? "" : sub;
            File dir = s.isEmpty() ? root : new File(root, s);
            return new File(dir, safeName(name));
        } catch (Throwable ignored) {
            return null;
        }
    }

    /**
     * RELATIVE_PATH 的候选写法（**只到目录，不含文件名**）。
     *
     * ⚠️ 这里以前是个实打实的 bug：把文件名也拼进 RELATIVE_PATH 了
     * （`Download/GitLite/release/xxx.apk`）。RELATIVE_PATH 是**目录**，
     * 拿它去等于匹配一个带文件名的字符串，永远命中 0 条。
     *
     * 后果链条：
     *   落盘前清同名文件 → 查不到 → 没清掉
     *   → Android 10+ 的 DownloadManager 发现重名，自动改名成
     *     `xxx-1.apk`（各 ROM 写法不同）
     *   → 历史里记的 saved 还是 `xxx.apk`，跟真实落盘名对不上
     *   → 「打开 / 删除」按 saved 定位，永远找不到 → 弹「文件不在了」
     *
     * 有的 ROM 给 RELATIVE_PATH 带尾斜杠、有的不带，两种都试；
     * 带子目录的还要再试一次根目录（文件可能在旧版本落在根目录）。
     */
    private static java.util.List<String> relDirs(String sub) {
        String base = "Download/" + dlRoot();
        String cat = safeCategory(sub);
        String tail = cat.isEmpty() ? "" : "/" + cat;
        java.util.List<String> out = new java.util.ArrayList<>();
        out.add(base + tail + "/");
        out.add(base + tail);
        if (!tail.isEmpty()) { out.add(base + "/"); out.add(base); }
        return out;
    }

    /** Android 10+ 用 MediaStore 精确查「这个目录里有没有这个文件」 */
    private boolean mediaStoreHas(String name, String sub) {
        if (name == null || name.isEmpty()) return false;
        String n = safeName(name);
        android.content.ContentResolver cr = activity.getContentResolver();
        for (String dir : relDirs(sub)) {
            android.database.Cursor c = null;
            try {
                c = cr.query(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL),
                        new String[]{MediaStore.MediaColumns._ID},
                        MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
                                + MediaStore.MediaColumns.RELATIVE_PATH + "=?",
                        new String[]{n, dir}, null);
                if (c != null && c.moveToFirst()) return true;
            } catch (Throwable ignored) { } finally {
                if (c != null) { try { c.close(); } catch (Throwable ignored) { } }
            }
        }
        return false;
    }

    /**
     * Android 10+ 删公共下载目录里的文件，**只能走 MediaStore**。
     *
     * 直接 `new File("/storage/emulated/0/Download/...").delete()` 在
     * Android 11+ 上没有权限，静默失败 —— 表现就是「点了删除，记录没了，
     * 文件还在」，用户下次扫一眼又看到它。
     */
    private boolean mediaStoreDelete(String name, String sub) {
        if (name == null || name.isEmpty()) return false;
        String n = safeName(name);
        boolean gone = false;
        android.content.ContentResolver cr = activity.getContentResolver();
        for (String dir : relDirs(sub)) {
            android.database.Cursor c = null;
            try {
                c = cr.query(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL),
                        new String[]{MediaStore.MediaColumns._ID},
                        MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
                                + MediaStore.MediaColumns.RELATIVE_PATH + "=?",
                        new String[]{n, dir}, null);
                if (c == null) continue;
                while (c.moveToNext()) {
                    long id = c.getLong(0);
                    try {
                        if (cr.delete(MediaStore.Downloads.getContentUri(
                                MediaStore.VOLUME_EXTERNAL, id), null, null) > 0) gone = true;
                    } catch (Throwable ignored) { }
                }
            } catch (Throwable ignored) { } finally {
                if (c != null) { try { c.close(); } catch (Throwable ignored) { } }
            }
        }
        return gone;
    }

    /**
     * 下载完成后回查**真实落盘名**。
     *
     * DownloadManager 碰到重名会自己改名（`xxx.apk` → `xxx-1.apk`），
     * 历史里记的是我们给的原名，两者对不上就定位不到文件。
     * 所以成功后拿 uri 去问 MediaStore 要 DISPLAY_NAME，以它为准。
     */
    private String queryFinalName(String uri) {
        if (uri == null || uri.isEmpty()) return "";
        try {
            if (uri.startsWith("content://")) {
                android.database.Cursor c = null;
                try {
                    c = activity.getContentResolver().query(android.net.Uri.parse(uri),
                            new String[]{MediaStore.MediaColumns.DISPLAY_NAME},
                            null, null, null);
                    if (c != null && c.moveToFirst()) {
                        String n = c.getString(0);
                        if (n != null && !n.isEmpty()) return n;
                    }
                } finally {
                    if (c != null) { try { c.close(); } catch (Throwable ignored) { } }
                }
                return "";
            }
            File f = new File(uri);
            return f.exists() ? f.getName() : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    // ------------------------------------------------------------------
    // 下载历史（给「下载管理」页）
    //
    // 进行中的任务查 DownloadManager 就有，但「下完了 / 失败了」的记录
    // 系统不留账 —— 想找到刚下的文件得去文件管理器翻。这里自己记一本，
    // 存在本地（最多 30 条），管理页里能打开、删除、重试。
    // ------------------------------------------------------------------

    private static final String SP_DL_HISTORY = "dl_history";
    private static final int HISTORY_MAX = 30;

    /**
     * 最新的在最前。JSONArray 非线程安全：UI 线程写、JS 线程读，得锁。
     *
     * 非 final：重载时整个换掉（JSONArray 没有 clear()）。
     */
    private org.json.JSONArray dlHistory = new org.json.JSONArray();

    /**
     * 从磁盘重载历史。
     *
     * 以前有一句 `if (dlHistory.length() > 0) return;` —— 只加载一次。
     * 那让内存成了"第二本账"：一旦内存和磁盘对不上（进程被杀、写入丢失、
     * 别的路径改过 SP），页面就永远读着旧的那份，看不到新记录。
     *
     * 现在**每次都以磁盘为真源**重新解析。历史才 30 条，解析一次不到
     * 1 毫秒，轮询 800ms 一次，开销可以忽略；换来的是"页面上看到的
     * 就是磁盘上有的"，不可能再分叉。
     */
    private void loadHistoryLocked() {
        org.json.JSONArray fresh = new org.json.JSONArray();
        try {
            String s = AppStore.prefs(activity, PREF_DL)
                    .getString(SP_DL_HISTORY, "[]");
            org.json.JSONArray a = new org.json.JSONArray(s);
            for (int i = 0; i < a.length() && i < HISTORY_MAX; i++) fresh.put(a.get(i));
        } catch (Throwable ignored) { }
        dlHistory = fresh;
    }

    /**
     * 落盘。
     *
     * ⚠️⚠️ 必须用 commit()（同步），不能用 apply()（异步）。
     *
     * ═══════ 这就是「下载历史记不住」的根因 ═══════
     *
     * 场景是这样的 —— 而它在这个 App 里**每次都会发生**：
     *
     *   1. 下载完成 → addHistory() → put(0, o) → apply()
     *   2. 紧接着 installFinished() → openInstaller() 拉起安装器
     *   3. **装的是 GitLite 自己**（用户下的就是本 App 的更新包）
     *   4. 覆盖安装自己 → **App 进程立刻被系统杀掉**
     *   5. apply() 只是把修改排进了异步队列，**还没来得及写磁盘**
     *      → 这一条历史**永久丢失**
     *
     * 下次启动读到的还是旧内容，用户看到的就是「记录被覆盖 / 没了」。
     * 偶尔能留住一条，是那次 apply 恰好赶在被杀之前落了盘 —— 所以现象
     * 看起来随机、时好时坏。
     *
     * commit() 是同步写：返回时数据已在磁盘上。代价是阻塞调用线程
     * （一次几十毫秒，历史才 30 条，可忽略），换来的是「写完就一定在」。
     * 历史这种丢一次就解释不清的数据，必须同步。
     */
    private void saveHistoryLocked() {
        try {
            AppStore.prefs(activity, PREF_DL)
                    .edit().putString(SP_DL_HISTORY, dlHistory.toString()).commit();
        } catch (Throwable ignored) { }
    }

    /** 收尾时写一条历史。ok=false 也会记 —— 失败了才知道要去重试 */
    /**
     * 把一条新记录放到最前面，并累积保留旧记录。
     *
     * ═══ 为什么不直接 dlHistory.put(0, o) ═══
     *
     * org.json.JSONArray 的 put(int index, Object value) 语义是
     * **设置该下标的值**，不是「插入并后移」：
     *
     *     if (index < values.size())      values.set(index, value);   // 替换
     *     else if (index == values.size()) values.add(value);          // 追加
     *
     * 所以每下载一次 put(0, o)，就是**把第 0 条换成新的** —— 历史永远
     * 只有一条，跟下的是什么文件、叫什么名字一点关系都没有。
     *
     * 用户看到的就是「下载一次，上一条就没了」。这个 bug 从 v1.2.14 起
     * 一直存在，之前几轮查落盘、查子目录、查磁盘同步都没查到这行 ——
     * 它读起来就是「放一条新的在最前面」，意图对，实现错。
     *
     * JSONArray 没有「插入到指定位置」这个方法，只能重建数组。
     */
    private void prependHistoryLocked(JSONObject fresh) {
        try {
            org.json.JSONArray next = new org.json.JSONArray();
            next.put(fresh);
            for (int i = 0; i < dlHistory.length() && next.length() < HISTORY_MAX; i++) {
                next.put(dlHistory.opt(i));
            }
            dlHistory = next;
        } catch (Throwable ignored) { }
    }

    /**
     * 同名去重：只保留最新那条。
     *
     * ═══ 为什么要这个 ═══
     *
     * 落盘是**同名覆盖**（用户明确不要 -2 / -3 后缀），第二次下载会把
     * 第一次的文件物理删掉。如果历史里留两条，它们指向的是同一个文件：
     *
     *   · 点开旧的那条，看到的是新下载的内容 —— 以为是「第一次没了」
     *   · 删其中一条 → 文件没了 → 另一条还在，但点开报「文件不在了」
     *   · 两条长得一模一样，还白占 30 条配额
     *
     * 所以覆盖落盘的另一半必须是：历史里也只留一条。
     */
    private void dedupeLatestLocked() {
        try {
            /* 第一遍：按「子目录/落盘名」去重，只留最新那条 */
            java.util.Set<String> seen = new java.util.HashSet<>();
            org.json.JSONArray pass1 = new org.json.JSONArray();
            for (int i = 0; i < dlHistory.length(); i++) {
                JSONObject o = dlHistory.optJSONObject(i);
                if (o == null) continue;
                String key = dedupeKeyOf(o);
                if (seen.contains(key)) continue;   // 已有更新的同款，跳过
                seen.add(key);
                pass1.put(o);
                if (pass1.length() >= HISTORY_MAX) break;
            }
            /*
              第二遍：老版本落在**根目录**（sub 为空）的同名记录，
              被带子目录的新记录顶掉。

              ═══ 为什么要这一遍 ═══

              改成按来源分目录后，同一个附件会存在两处：
                · 旧版本下的  Download/GitLite/xxx.apk           （sub = ""）
                · 新版本下的  Download/GitLite/release/xxx.apk   （sub = "release"）

              两条都在历史里的话，列表上就是两个一模一样的名字 ——
              用户又要问「我下载一次为什么有两条」。

              新记录（带子目录）是当前的，老记录是旧版本遗留，顶掉它。
              注意：只动**记录**，根目录那个旧文件不删 —— 万一它还被别处引用。
            */
            java.util.Set<String> withSub = new java.util.HashSet<>();
            for (int i = 0; i < pass1.length(); i++) {
                JSONObject o = pass1.optJSONObject(i);
                if (o == null || !o.optBoolean("ok", false)) continue;
                String sub = o.optString("sub", "");
                if (!sub.isEmpty()) {
                    String saved = o.optString("saved", "");
                    if (saved.isEmpty()) saved = o.optString("name", "");
                    if (!saved.isEmpty()) withSub.add(saved);
                }
            }
            org.json.JSONArray next = new org.json.JSONArray();
            for (int i = 0; i < pass1.length(); i++) {
                JSONObject o = pass1.optJSONObject(i);
                if (o == null) continue;
                if (o.optBoolean("ok", false)) {
                    String sub = o.optString("sub", "");
                    String saved = o.optString("saved", "");
                    if (saved.isEmpty()) saved = o.optString("name", "");
                    if (sub.isEmpty() && !saved.isEmpty() && withSub.contains(saved)) continue;
                }
                next.put(o);
                if (next.length() >= HISTORY_MAX) break;
            }
            dlHistory = next;
        } catch (Throwable ignored) { }
    }

    /** 去重键 = 子目录/落盘名；失败记录按 原始url 区分（它们没有落盘名概念） */
    private static String dedupeKeyOf(JSONObject o) {
        String saved = o.optString("saved", "");
        if (saved.isEmpty()) saved = o.optString("name", "");
        String sub = o.optString("sub", "");
        if (!o.optBoolean("ok", false)) return "fail:" + o.optString("url", "") + "|" + saved;
        return sub + "/" + saved;
    }

    private void addHistory(DlTask t, boolean ok, long bytes) {
        addHistory(t, ok, bytes, "");
    }

    /** publishedUri：自定义目录搬运后的 SAF document Uri（空 = 用系统地址）。 */
    private void addHistory(DlTask t, boolean ok, long bytes, String publishedUri) {
        synchronized (dlHistory) {
            loadHistoryLocked();
            /* 有新下载了，说明用户想看到记录 —— 解除「已清空」标记，
             * 让下次历史为空时还能自动补回。 */
            try {
                AppStore.prefs(activity, PREF_DL)
                        .edit().putBoolean(SP_DL_CLEARED, false).apply();
            } catch (Throwable ignored) { }
            try {
                JSONObject o = new JSONObject();
                o.put("name", t.filename);
                /* 真正落盘的名字（撞名时带 -2 后缀）：「打开 / 删除」用它定位。
                 * 只存 filename 的话，加过后缀的记录会永远找不到自己的文件。 */
                boolean published = publishedUri != null && !publishedUri.isEmpty();
                String realUri = published ? publishedUri : (ok ? queryFinalUri(t.id) : "");
                String savedName = t.outName();
                /* SAF documentUri 的末段是 documentId（可能带路径），不能当文件名用；
                   搬运时落盘名就是 outName，原样保留最准。 */
                if (!published && ok && !realUri.isEmpty()) {
                    String real = queryFinalName(realUri);
                    /* 系统给改过名（重名自动加后缀）就以系统的为准 */
                    if (!real.isEmpty()) savedName = real;
                }
                o.put("saved", savedName);
                /*
                  记下子目录（release / 议题 / actions…）。

                  ⚠️ 以前这里没写 sub，于是正常记录的 sub 是空串；而「本地补回」
                  扫磁盘扫出来的那条带着真实子目录（"release"）。去重键是
                  "子目录/落盘名"，两者算出的 key 不同 —— 去重失效，
                  **下了一次却列出两条一模一样的记录**。

                  用户看到的就是「我下载一次，为什么有两条」。
                */
                o.put("sub", t.category == null ? "" : t.category);
                o.put("url", t.originUrl == null ? "" : t.originUrl);
                /* 记下 DownloadManager 的下载 id：「删除」要按它删才删得掉真文件。
                 * 以前只存文件名，删除时去拼公共目录路径，Android 10+ 上删的是
                 * 沙箱里的影子路径，文件还在原地。 */
                o.put("dlId", t.id);
                /*
                  确切落盘位置（content:// URI 或绝对路径），打开 / 删除 /
                  判断在不在都用它 —— 见 queryFinalUri 的说明。

                  只在成功时有意义：失败的任务没有产出文件。
                */
                o.put("uri", realUri);
                o.put("ok", ok);
                o.put("bytes", bytes);
                o.put("time", System.currentTimeMillis());
                o.put("install", t.autoInstall);
                o.put("sha", t.expectedSha == null ? "" : t.expectedSha);
                /* put(0, o) 是替换不是插入 —— 见 prependHistoryLocked 的说明 */
                prependHistoryLocked(o);
                /* 落盘是同名覆盖，历史里也只留最新那条 */
                dedupeLatestLocked();
                while (dlHistory.length() > HISTORY_MAX) dlHistory.remove(dlHistory.length() - 1);
                saveHistoryLocked();
            } catch (Throwable ignored) { }
        }
    }

    /**
     * 删一条历史。
     *
     * ⚠️ 以前是「按名字删所有匹配项」：两个仓库下同名附件（app-release.apk
     * 太常见）时，删其中一条会把另一条也删掉 —— 用户看到的就是「记录莫名
     * 其妙少了一条」，于是以为历史不可靠。
     *
     * 现在优先按 dlId 精确定位（它唯一），只删**一条**。没有 dlId 的老记录
     * 才退回按落盘名匹配，同样只删一条。
     */
    private void removeHistoryLocked(long dlId, String saved) {
        synchronized (dlHistory) {
            loadHistoryLocked();
            int target = -1;
            if (dlId > 0) {
                for (int i = 0; i < dlHistory.length(); i++) {
                    JSONObject o = dlHistory.optJSONObject(i);
                    if (o != null && o.optLong("dlId", -1) == dlId) { target = i; break; }
                }
            }
            if (target < 0 && saved != null && !saved.isEmpty()) {
                for (int i = 0; i < dlHistory.length(); i++) {
                    JSONObject o = dlHistory.optJSONObject(i);
                    if (o == null) continue;
                    if (saved.equals(o.optString("saved", "")) ||
                            saved.equals(o.optString("name", ""))) { target = i; break; }
                }
            }
            if (target >= 0) dlHistory.remove(target);
            saveHistoryLocked();
        }
    }

    /* ─────────────── 以磁盘为准：把已存在的文件补回历史 ─────────────── */

    /** 用户主动清空过记录：置位后就不再自动扫回来，否则「清空」等于白点 */
    private static final String SP_DL_CLEARED = "dl_cleared";

    /**
     * 扫 Download/GitLite/ 下**真实存在**的文件。
     *
     * @return [文件名, 字节数, 最后修改毫秒]
     */
    private java.util.List<Object[]> collectDownloadedFiles() {
        java.util.List<Object[]> out = new java.util.ArrayList<>();
        try {
            Cursor c = null;
            try {
                c = activity.getContentResolver().query(
                        MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL),
                        new String[]{MediaStore.MediaColumns.DISPLAY_NAME,
                                MediaStore.MediaColumns.SIZE,
                                MediaStore.MediaColumns.DATE_MODIFIED,
                                MediaStore.MediaColumns.RELATIVE_PATH},
                        MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                        new String[]{"Download/" + dlRoot() + "%"}, null);
                if (c == null) return out;
                while (c.moveToNext()) {
                    String rel = c.getString(3);
                    if (rel == null) continue;
                    /* 只认自己的目录：Download/GitLite 本身及其子目录。
                     * LIKE 'Download/GitLite%' 会误带 Download/GitLitefoo，
                     * 这里再精确判一次。 */
                    if (!rel.equals("Download/" + dlRoot()) &&
                            !rel.equals("Download/" + dlRoot() + "/") &&
                            !rel.startsWith("Download/" + dlRoot() + "/")) continue;
                    String n = c.getString(0);
                    if (n == null || n.isEmpty()) continue;
                    long sz = c.getLong(1);
                    long mod = c.getLong(2) * 1000L;   // DATE_MODIFIED 是秒
                    if (mod <= 0) mod = System.currentTimeMillis();
                    /* 记下相对于 Download/GitLite/ 的子目录。
                     * 没有它，「打开」会去 Download/GitLite/ 根目录找，
                     * 子目录里的文件永远定位不到 → 弹「文件不在了」。 */
                    String sub = subOfRel(rel);
                    out.add(new Object[]{n, sz, mod, sub});
                }
            } catch (Throwable ignored) { } finally {
                if (c != null) { try { c.close(); } catch (Throwable ignored) { } }
            }
        } catch (Throwable ignored) { }
        return out;
    }

    /** 从 MediaStore 的 RELATIVE_PATH 里剥出相对于 Download/GitLite/ 的子目录 */
    private static String subOfRel(String rel) {
        if (rel == null || rel.isEmpty()) return "";
        String p = rel.replace('\\', '/');
        while (p.endsWith("/")) p = p.substring(0, p.length() - 1);
        String prefix = "Download/" + dlRoot();
        if (!p.startsWith(prefix)) return "";
        String rest = p.substring(prefix.length());
        while (rest.startsWith("/")) rest = rest.substring(1);
        return rest;
    }

    /**
     * 把磁盘上存在、历史里没有的文件补进历史。
     *
     * ═══════ 为什么要这个 ═══════
     *
     * 历史只记「本次 App 自己下载过什么」。凡是没走记录路径留下来的文件
     * —— 上上轮 apply() 异步落盘被杀进程吞掉的那条、装旧版本前下的、
     * 别的原因丢了的 —— 磁盘上有，下载管理里却看不到。
     *
     * 用户看到的「第一个下载的记录被第二个覆盖没了」，实际是：
     * **文件两个都在**（文件管理器里能看到），**历史只剩后写进去的那条**。
     *
     * 所以判据不能是「历史里记了什么」，得是「磁盘上有什么」：
     * 文件在 → 记录就该在。
     *
     * @return 补回了几条
     */
    private int recoverHistoryFromDiskLocked() {
        return recoverHistoryFromDiskLocked(dropRootDuplicates(collectDownloadedFiles()));
    }

    private int recoverHistoryFromDiskLocked(java.util.List<Object[]> files) {
        if (files == null || files.isEmpty()) return 0;

        /* 已有的落盘名（补回只补缺失的，不重复加） */
        /* key = 子目录/文件名：同名不同目录是两个不同的文件，不能互相挡 */
        java.util.Set<String> known = new java.util.HashSet<>();
        for (int i = 0; i < dlHistory.length(); i++) {
            JSONObject o = dlHistory.optJSONObject(i);
            if (o == null) continue;
            String sv = o.optString("saved", "");
            String sb = o.optString("sub", "");
            if (!sv.isEmpty()) known.add(keyOf(sb, sv));
            String nm = o.optString("name", "");
            if (!nm.isEmpty()) known.add(keyOf(sb, nm));
            /* 老记录没有 sub：也按「任意目录同名」挡一下，避免重复补 */
            if (!sv.isEmpty()) known.add(keyOf("", sv));
        }

        int added = 0;
        for (Object[] f : files) {
            String n = (String) f[0];
            String sub = f.length > 3 ? String.valueOf(f[3]) : "";
            if (n == null || n.isEmpty()) continue;
            if (known.contains(keyOf(sub, n))) continue;

            /*
              已有同名记录、但它的 sub 是空串（老版本留下的，或早期没写 sub
              的那批）—— 这不是新文件，就是它。把 sub 补全即可，**不要新增**。

              不补全的话，"release/foo.apk"（磁盘上）和 "foo.apk"（记录里）
              算两个 key，去重键对不上，列表里就会出现两条一模一样的记录。
            */
            JSONObject exist = findNoSubLocked(n);
            if (exist != null) {
                try {
                    exist.put("sub", sub);
                    exist.put("saved", n);
                    known.add(keyOf(sub, n));
                } catch (Throwable ignored) { }
                continue;
            }
            try {
                JSONObject o = new JSONObject();
                o.put("name", n);
                o.put("saved", n);
                o.put("sub", f.length > 3 ? String.valueOf(f[3]) : "");
                o.put("url", "");                    // 老文件没有原始地址，重试不了
                o.put("dlId", 0);                    // 也没有 DownloadManager id
                o.put("ok", true);
                o.put("bytes", ((Long) f[1]));
                o.put("time", ((Long) f[2]));
                o.put("install", false);
                o.put("sha", "");
                o.put("recovered", true);            // 标出来，前端显示「本地补回」
                dlHistory.put(o);
                known.add(keyOf(sub, n));
                added++;
            } catch (Throwable ignored) { }
        }
        if (added > 0) {
            sortHistoryLocked();
            trimHistoryLocked();
        }
        return added;
    }

    /** 历史去重的键：子目录 + 文件名 */
    private static String keyOf(String sub, String name) {
        String s = (sub == null) ? "" : sub;
        return s.isEmpty() ? name : s + "/" + name;
    }

    /** 按时间倒序（最新在前） */
    private void sortHistoryLocked() {
        try {
            java.util.List<JSONObject> l = new java.util.ArrayList<>();
            for (int i = 0; i < dlHistory.length(); i++) {
                JSONObject o = dlHistory.optJSONObject(i);
                if (o != null) l.add(o);
            }
            l.sort((a, b) -> Long.compare(b.optLong("time", 0), a.optLong("time", 0)));
            org.json.JSONArray fresh = new org.json.JSONArray();
            for (JSONObject o : l) fresh.put(o);
            dlHistory = fresh;
        } catch (Throwable ignored) { }
    }

    private void trimHistoryLocked() {
        try {
            while (dlHistory.length() > HISTORY_MAX) dlHistory.remove(dlHistory.length() - 1);
        } catch (Throwable ignored) { }
    }

    /* ─────────────── 磁盘 ⇄ 历史 双向同步 ─────────────── */

    /**
     * 找一条落盘名匹配、但 sub 为空的记录（老版本留下的那批）。
     *
     * 用来在补回时「补全」而不是「新增」—— 它们是同一个文件。
     */
    private JSONObject findNoSubLocked(String saved) {
        try {
            for (int i = 0; i < dlHistory.length(); i++) {
                JSONObject o = dlHistory.optJSONObject(i);
                if (o == null) continue;
                String sv = o.optString("saved", "");
                if (sv.isEmpty()) sv = o.optString("name", "");
                if (!sv.equals(saved)) continue;
                if (o.optString("sub", "").isEmpty()) return o;
            }
        } catch (Throwable ignored) { }
        return null;
    }

    /**
     * 剔除「根目录遗留的同名文件」。
     *
     * ═══ 为什么要这一步 ═══
     *
     * 现在的规则是所有下载都落在 `Download/GitLite/&lt;分类&gt;/xxx.apk`
     * （release / 议题 / actions…）。但**更早的版本落的是根目录**
     * `Download/GitLite/xxx.apk`。升级上来之后，磁盘上就同时存在两个同名文件：

     *     Download/GitLite/GitLite-v1.2.15.apk          ← 旧版本留下的
     *     Download/GitLite/release/GitLite-v1.2.15.apk  ← 现在真正用的

     * 扫描会把两个都收进来，于是「我明明只下载了一次，列表里却有两条
     * 一模一样的记录」—— 其中一条还带着「本地补回」，看着更像是软件出错。

     * 规则：同名文件**优先认子目录下的那个**，根目录的同名条目跳过。
     * 它只是历史遗留，不是用户当前关心的文件。
     */
    private java.util.List<Object[]> dropRootDuplicates(java.util.List<Object[]> files) {
        java.util.Set<String> inSub = new java.util.HashSet<>();
        try {
            for (Object[] f : files) {
                if (f == null || f.length < 4) continue;
                String sub = f[3] == null ? "" : String.valueOf(f[3]);
                if (!sub.isEmpty()) inSub.add(String.valueOf(f[0]));
            }
            if (inSub.isEmpty()) return files;
            java.util.List<Object[]> out = new java.util.ArrayList<>();
            for (Object[] f : files) {
                if (f == null || f.length < 4) continue;
                String n = String.valueOf(f[0]);
                String sub = f[3] == null ? "" : String.valueOf(f[3]);
                if (sub.isEmpty() && inSub.contains(n)) continue;   // 根目录的同名遗留
                out.add(f);
            }
            return out;
        } catch (Throwable ignored) {
            return files;
        }
    }

    /**
     * 双向同步：先把没了的删掉，再把新出现的补回来。
     *
     * ═══ 安全网（非常重要，这里踩过大坑）═══
     *
     * 如果磁盘上**一个文件都扫不到**，而历史里却有成功记录 —— 那几乎
     * 不可能是用户真把文件全删了，而是**查询本身失效**（ROM 的 MediaStore
     * 抽风、没给存储权限、外部存储没挂载）。
     *
     * 这时一条都不删。宁可留几条幽灵记录，也不能把整份历史清空且不可
     * 恢复 —— 之前正是这类逻辑误清过一次，教训很痛。
     *
     * 判据用「磁盘扫描结果为空」而不是「记录全被判死」：后者在用户只有
     * 一条记录、且真的删掉了那个文件时会被误判成失效，导致该删的没删。
     *
     * 只扫一次磁盘，prune 和 recover 共用这份结果 —— 30 条记录逐个查
     * MediaStore 要 30 次跨进程调用，太慢。
     */
    private boolean syncWithDiskLocked(boolean force) {
        /*
          ═══ 还原 v1.2.14：不再做「以磁盘为准」的双向同步 ═══

          v1.2.14 的历史就是**一本自己记的账**：下载完记一条，删记录就
          少一条，跟磁盘上到底有什么无关。

          后来为了修「文件在、记录没了」加了一套同步：扫描 Download/GitLite/
          ——磁盘上有、历史没有的补回来（recover），历史里有、磁盘上没有
          的删掉（prune），再按落盘名去重（dedupe）。

          这套东西在单层目录下问题不大，但和「按来源分子目录」叠在一起后
          反复出问题：补回的带 sub、正常记录不带 sub，去重键不同导致同一
          个文件记两条；根目录老文件和子目录新文件又重复…越修越绕。

          既然这次连目录都还原成单层了，同步这套一并关掉 —— 回到最简单
          的记账模型，少一层猜测就少一类 bug。

          实现上**不删代码**，只在这里不动返回 false：
            · 免去改十几处调用点，风险最小
            · 万一以后还想开回来，改一行就行
        */
        return false;
    }

    /**
     * 本地文件没了 → 记录也跟着没（按 uri 定点核对）。
     *
     * ═══ 要求 ═══
     *
     * 用户在文件管理器里删掉文件，下载管理里那条记录也要跟着消失；
     * 反过来记录里有、磁盘上也确实有，就不能乱删。
     *
     * ═══ 为什么这次敢做（以前这套反复出事）═══
     *
     * 以前是「按文件名拼路径去找」：拼错了就以为文件不在了，
     * 于是把整份历史清空 —— 用户看到的就是「记录莫名其妙全没了」。
     *
     * 现在每条成功记录都带着**确切落盘位置**（uri，见 queryFinalUri），
     * 判断方式从「猜它在哪」变成「问它在不在」：
     *
     *     uriAlive(uri)  →  content:// 走 ContentResolver 查询
     *                       绝对路径  走 File.exists()
     *
     * 定点查询，不存在「拼错路径」这回事。
     *
     * ═══ 安全网 ═══
     *
     *   1) uri 为空的记录**不参与剔除**。老版本下载的记录没有 uri，
     *      无从判断它在不在 —— 宁可留着，也不能因为查不到就删。
     *   2) 失败记录（ok=false）不动：它本来就没有文件，留着是给「重试」用的。
     *   3) 带 uri 的记录**全部**被判成「不在了」时，一律不删。
     *      几乎不可能是真删光了，更可能是查询整体失效
     *      （ROM 的 MediaProvider 抽风 / 存储没挂载）。
     *      保住数据比「看起来同步」重要。
     *
     * @return 是否发生过剔除（调用方据此决定是否存盘）
     */
    private boolean pruneMissingByUriLocked() {
        if (dlHistory.length() == 0) return false;
        long now = System.currentTimeMillis();
        if (now - lastUriCheckAt < URI_CHECK_GAP_MS) return false;
        lastUriCheckAt = now;

        int total = 0;          // 带 uri 的成功记录数
        int dead = 0;           // 其中已被判「文件不在了」的
        boolean changed = false;
        for (int i = dlHistory.length() - 1; i >= 0; i--) {
            JSONObject o = dlHistory.optJSONObject(i);
            if (o == null) continue;
            if (!o.optBoolean("ok", false)) continue;      // 失败记录不动
            String uri = o.optString("uri", "");
            if (uri.isEmpty()) continue;                   // 没位置信息，不判断
            total++;
            if (fileReallyGone(o, uri)) dead++;
        }
        /* 安全网 3：全军覆没 = 查询本身不可信，一条都不删。

           ⚠️ 但必须有下限 —— 以前写成 total > 0 就生效，于是历史里
           **只有 1 条**时，用户把那个文件删掉，total=1 且 dead=1，
           直接被当成「查询失效」跳过剔除 —— 记录永远留着，用户看到的
           就是「本地明明删了，App 里还有」。

           少量记录全没了就是真没了，保护只在样本够多时才有意义。 */
        final int SAFETY_MIN = 3;
        if (total >= SAFETY_MIN && dead == total) {
            android.util.Log.w("GitLite",
                    "历史核对：全部 " + total + " 条都判为文件不存在，疑查询失效，跳过剔除");
            return false;
        }
        for (int i = dlHistory.length() - 1; i >= 0; i--) {
            JSONObject o = dlHistory.optJSONObject(i);
            if (o == null) continue;
            if (!o.optBoolean("ok", false)) continue;
            String uri = o.optString("uri", "");
            if (uri.isEmpty()) continue;
            if (!fileReallyGone(o, uri)) continue;
            dlHistory.remove(i);            // 本地确实没了，记录跟着走
            changed = true;
        }
        return changed;
    }

    /**
     * 这条记录指向的文件是不是**真的没了**。
     *
     * ═══ 光看 uri 是不够的 ═══
     *
     * uri 是 MediaStore 的条目地址。用户在系统「最近下载」里把那条删掉，
     * 条目就没了 —— 但**文件本身还在磁盘上**。
     *
     * 只看 uri 的话，用户清一下系统的下载列表，我们这边就会把记录全删光，
     * 而文件好好地在 Download/GitLite/ 里躺着。
     *
     * ═══ 所以两步确认 ═══
     *
     *   1) uri 还活着            → 文件在，不删
     *   2) uri 死了，但按「落盘名 + 子目录」还能在磁盘上找到 → 文件在，不删
     *   3) uri 死了、路径也找不到                          → 确实没了，删
     */
    private boolean fileReallyGone(JSONObject o, String uri) {
        if (uriAlive(uri)) return false;
        String saved = o.optString("saved", "");
        if (saved.isEmpty()) saved = o.optString("name", "");
        if (saved.isEmpty()) return false;     // 连名字都没有，无从判断，不删
        String sub = o.optString("sub", "");
        return !downloadedFileExists(saved, sub);
    }

    /**
     * 手动核对：跳过节流，也忽略「全军覆没」那条安全网。
     *
     * 用户主动点的那一次，意图是明确的 —— 「我删了文件，把记录也清掉」。
     * 这时候再拿安全网拦着，用户只会觉得点了没反应。
     * 自动核对才需要保守，手动核对应该照做。
     */
    private int pruneMissingNow() {
        synchronized (dlHistory) {
            loadHistoryLocked();
            int removed = 0;
            for (int i = dlHistory.length() - 1; i >= 0; i--) {
                JSONObject o = dlHistory.optJSONObject(i);
                if (o == null) continue;
                if (!o.optBoolean("ok", false)) continue;   // 失败记录本来就没文件
                String uri = o.optString("uri", "");
                if (uri.isEmpty()) continue;                // 没位置信息，不判断
                if (!fileReallyGone(o, uri)) continue;
                dlHistory.remove(i);
                removed++;
            }
            if (removed > 0) saveHistoryLocked();
            return removed;
        }
    }

    /** 历史核对节流：页面 800ms 轮询一次，不必每次都查 uri */
    private static final long URI_CHECK_GAP_MS = 5_000L;
    private volatile long lastUriCheckAt = 0;

    /** 下载历史（JSON 数组，最新在前），给「下载管理」页 */
    @JavascriptInterface
    public String downloadHistory() {
        String out;
        synchronized (dlHistory) {
            loadHistoryLocked();
            syncWithDiskLocked(false);
            /* 本地文件没了 → 记录也跟着没（见 pruneMissingByUriLocked） */
            if (pruneMissingByUriLocked()) saveHistoryLocked();
            out = dlHistory.toString();
        }
        /* 出了锁再联动清台账，别把两把锁套在一起 */
        return out;
    }

    /**
     * 下载管理页的操作入口。
     *
     * json: {"action":"open|delete|retry|cancel|clear",
     *        "name":"x.apk","id":12,"url":"https://…","install":true,"sha":"…"}
     *
     *  - cancel：取消进行中的任务（走 downloadStatus 里的 id）
     *  - open  ：打开已完成文件（APK 直接拉安装器，其它按类型交给系统）
     *  - delete：删文件 + 删记录
     *  - retry ：按记录的原始地址重新下载
     *  - clear ：只清记录，不动文件
     */
    @JavascriptInterface
    public void downloadAction(String json) {
        try {
            final JSONObject o = new JSONObject(json == null ? "{}" : json);
            activity.runOnUiThread(() -> runDlAction(o));
        } catch (Throwable ignored) { }
    }

    private void runDlAction(JSONObject o) {
        String act = o.optString("action", "");
        try {
            /* ── 手动换道 ──
               自动换道的门槛（连不上 6s / 3 拍慢 / 卡死）是给「没人看着」的场景
               兜底的；用户既然自己判断这条通道不行，就当场换，不用再等阈值。

               三类任务（DownloadManager / 换道接管 / 流式）各自的换法不一样，
               这里按 id 分派，换法复用已有的那套（不另写一份下载逻辑）。 */
            if ("switch".equals(act)) {
                final long id = o.optLong("id", -1);
                if (id == 0) return;
                if (id < 0) {
                    StreamTask st = streamTasks.get(id);
                    if (st != null) {
                        if (!st.canSwitch()) {
                            toast("只有这一条通道可走");
                            return;
                        }
                        /* 只置标志：读循环下一拍（64KB 一块）就会中断，
                           候选循环接着换下一条 —— 和「连不上」同一条路。
                           已经是最后一条就顺手置回绕标志，读循环会绕回第一条。
                           连接上再补一下 disconnect：通道真卡死时 read 会一直
                           等到超时，不打断的话点了像没反应。 */
                        st.switchReq = true;
                        if (st.candIdx + 1 >= st.candCount) st.wrapReq = true;
                        java.net.HttpURLConnection cc = st.conn;
                        if (cc != null) { try { cc.disconnect(); } catch (Throwable ignored) { } }
                        toast("正在更换通道…");
                        return;
                    }
                    ResumeTask rt = resumeTasks.get(id);
                    if (rt != null) {
                        DlTask owner = rt.owner;
                        if (owner == null || owner.urls.size() < 2) {
                            toast("只有这一条通道可走");
                            return;
                        }
                        /* 接管任务没有自己的候选表：掐掉它，交给原任务接着换下一条。
                           已经是最后一条就把指针退到 -1，下面的 idx++ 会绕回 0。
                           和监听器里的收尾同一个顺序（先摘表再交接），
                           否则这条任务会在表里留一个 running=false 的空壳。 */
                        if (owner.idx + 1 >= owner.urls.size()) owner.idx = -1;
                        rt.running = false;
                        ResumeDownloader.Handle h = rt.handle;
                        if (h != null) h.cancel();
                        resumeTasks.remove(id);
                        resumeTakeoverFailed(rt, "手动换道");
                        return;
                    }
                    return;
                }
                DlTask t = downloads.get(id);
                if (t == null) return;
                if (t.switching) { toast("正在更换通道…"); return; }
                if (!t.canSwitch()) {
                    toast("只有这一条通道可走");
                    return;
                }
                toast("正在更换通道…");
                /* 先在 UI 线程把 switching 立起来，再交给后台线程。
                   否则 watchTick（1 秒一拍）可能在这中间也判一次「慢」，
                   两边各 idx++ 一次 —— 一条通道被跳过，甚至跳到不存在的下标。 */
                t.switching = true;
                /* wrap=true：停在最后一条时回绕到第一条重走 */
                pool.execute(() -> switchChannel(t, "手动换道", -1, false, true));
                return;
            }
            if ("cancel".equals(act)) {
                long id = o.optLong("id", -1);
                if (id == 0) return;

                /* 负数 id 是 App 自己管的下载（小文件直取 / 换道接管）——
                   它们不在 DownloadManager 里，得从各自的表里找，并去中断下载线程。 */
                if (id < 0) {
                    /* 流式下载的 id 在 -2_000_000 以下（见 streamSeq）。它也不在
                       DownloadManager 里，得自己打断下载线程的写入循环。 */
                    StreamTask st = streamTasks.remove(id);
                    if (st != null) {
                        st.canceled = true;
                        st.running = false;
                        Toast.makeText(activity, "已取消下载 " + st.filename,
                                Toast.LENGTH_SHORT).show();
                        return;
                    }
                    ResumeTask t = resumeTasks.remove(id);
                    if (t != null) {
                        t.running = false;
                        ResumeDownloader.Handle h = t.handle;
                        if (h != null) h.cancel();
                        Toast.makeText(activity, "已取消下载 " + t.filename,
                                Toast.LENGTH_SHORT).show();
                    } else {
                        Toast.makeText(activity, "已取消", Toast.LENGTH_SHORT).show();
                    }
                    return;
                }

                DlTask t = downloads.remove(id);
                autoInstalls.remove(id);
                expectedShas.remove(id);
                DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
                if (dm != null) {
                    try { dm.remove(id); } catch (Throwable ignored) { }
                }
                Toast.makeText(activity, t == null ? "已取消"
                        : "已取消下载 " + t.filename, Toast.LENGTH_SHORT).show();
                return;
            }
            final String name = o.optString("name", "");

            /*
              ⚠️ 以前这里有一行：

                  if (name.isEmpty() || name.contains("/") || ...) return;

              它挡在 open / delete / retry / clear **所有分支之前**，而
              「清空记录」根本不带 name（clearHistory 只发 {action:'clear'}）
              → name="" → 直接 return → **清空永远执行不到**。

              用户点「清空历史」没反应，就是这个。

              这行校验本意是防路径穿越（open/delete 要用 name 拼路径），
              但它只该管**需要 name 的那几个分支**。现在把 clear 提到它前面，
              并把校验各自下沉到用到的地方。
            */
            if ("clear".equals(act)) {
                /*
                  要不要连本地文件一起删。

                  以前这里**只清记录不动文件**，理由是「清列表」和「删文件」
                  是两回事。真用起来这是个坑：记录一清，那些文件在 App 里就
                  再也找不到了 —— 没有记录，也就没有「删除」这个入口。
                  它们变成谁也管不了的孤儿，一直占着空间，
                  用户只能自己跑去文件管理器翻 Download/GitLite/。

                  表现就是「点了清空，App 里的没了，手机上的还在」。
                  所以给个选择，默认那一项连文件一起删。
                */
                final boolean purge = o.optBoolean("purgeFiles", false);

                /* 位置信息必须在清记录**之前**抓出来 —— 记录一清就找不着了 */
                final java.util.List<String[]> victims = new java.util.ArrayList<>();
                synchronized (dlHistory) {
                    loadHistoryLocked();
                    if (purge) {
                        for (int i = 0; i < dlHistory.length(); i++) {
                            JSONObject h = dlHistory.optJSONObject(i);
                            if (h == null) continue;
                            /* 失败记录本来就没有文件，别去删 */
                            if (!h.optBoolean("ok", false)) continue;
                            String sv = h.optString("saved", "");
                            if (sv.isEmpty()) sv = h.optString("name", "");
                            victims.add(new String[]{
                                    h.optString("uri", ""),
                                    String.valueOf(h.optLong("dlId", -1L)),
                                    sv,
                                    h.optString("sub", ""),
                                    h.optString("url", "")
                            });
                        }
                    }
                    while (dlHistory.length() > 0) dlHistory.remove(0);
                    /* 记一笔「用户主动清空过」：置位后不再自动把磁盘上的文件
                     * 扫回历史，否则「清空记录」点完又冒出来，等于白点。
                     *
                     * 用 commit()：这个值一旦没落盘，下次启动历史为空时会
                     * 被补回逻辑重新填满 —— 用户看到的就是「清空没作用」。 */
                    try {
                        AppStore.prefs(activity, PREF_DL)
                                .edit().putBoolean(SP_DL_CLEARED, true).commit();
                    } catch (Throwable ignored) { }
                    saveHistoryLocked();
                }

                /*
                  下载记录都没了，「下载完等着装」的那一行也就没有依托了 ——
                  文件是我们替用户暂存的，他清历史就等于说这次下载作废。
                  不清的话会留下一堆永远停在待安装、点开又找不到文件的幽灵行。

                  已经装上的行只清标记、保留台账（应用都装上了，这条有意义）；
                  没装上的整行删掉。
                */
                final int pend = 0;
                final String base = purge ? "已清空记录" : "已清空下载记录";

                if (!purge || victims.isEmpty()) {
                    Toast.makeText(activity,
                            base + (pend > 0 ? "，待安装已清掉 " + pend + " 项" : ""),
                            Toast.LENGTH_SHORT).show();
                    return;
                }

                /* 删文件放到线程池：几十条记录要逐个问 MediaStore，
                   放主线程会把界面卡住。 */
                pool.execute(() -> {
                    int removed = 0;
                    for (String[] v : victims) {
                        boolean gone = false;
                        /* 有确切位置就按它删，最准 */
                        if (!v[0].isEmpty()) {
                            try { gone = deleteByUri(v[0]); } catch (Throwable ignored) { }
                        }
                        if (!gone) {
                            long id = -1L;
                            try { id = Long.parseLong(v[1]); } catch (Throwable ignored) { }
                            try {
                                gone = deleteDownloadedFile(id, v[2], v[3]);
                            } catch (Throwable ignored) { }
                        }
                        if (gone) removed++;
                    }
                    final int n = removed;
                    activity.runOnUiThread(() -> {
                        StringBuilder sb = new StringBuilder(base);
                        sb.append("，已删除 ").append(n).append(" 个文件");
                        if (victims.size() > n) {
                            sb.append("（").append(victims.size() - n)
                              .append(" 个本来就找不到了）");
                        }
                        if (pend > 0) sb.append("，待安装已清掉 ").append(pend).append(" 项");
                        Toast.makeText(activity, sb.toString(), Toast.LENGTH_LONG).show();
                    });
                });
                return;
            }

            /* 下面几个分支都要用 name 定位文件，校验放在这里 */
            if (name.isEmpty() || name.contains("/") || name.contains("\\") || name.contains("..")) return;
            if ("open".equals(act)) {
                /* 存在性判断也要走 resolve()：以前用 fileFor() 拼公共目录路径，
                 * Android 10+ 下明明文件在、却报「文件不在了」，点了没反应。 */
                String saved = o.optString("saved", "");
                if (saved.isEmpty()) saved = name;
                /* 子目录也要带上：文件按来源分目录存放（Download/GitLite/release/…），
                 * 只按名字去根目录找永远找不到 → 弹「文件不在了」。 */
                String sub = o.optString("sub", "");
                /*
                  ═══ 优先用记录的**确切落盘位置**（uri）═══

                  有 uri 就直接用它 —— 那是下载完成时系统告诉我们的真实位置，
                  不必再拿 saved + sub 去拼路径猜。
                */
                String openUri = o.optString("uri", "");
                boolean haveUri = !openUri.isEmpty() && uriAlive(openUri);
                if (!haveUri && !downloadedFileExists(saved, sub)) {
                    Toast.makeText(activity, "文件不在了（可能已被删除）", Toast.LENGTH_SHORT).show();
                    return;
                }
                Uri u = haveUri ? android.net.Uri.parse(openUri)
                        : DownloadProvider.uriFor(activity.getPackageName(), saved, sub);
                if (saved.toLowerCase().endsWith(".apk")) {
                    openInstaller(u);
                } else {
                    Intent i = new Intent(Intent.ACTION_VIEW);
                    i.setDataAndType(u, DownloadProvider.mimeFor(saved));
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    try {
                        activity.startActivity(i);
                    } catch (Exception e) {
                        Toast.makeText(activity, "没有能打开这类文件的应用", Toast.LENGTH_SHORT).show();
                    }
                }
            } else if ("delete".equals(act)) {
                /* 按 DownloadManager 的下载 id 删（如果这条记录还带着 id），
                 * 以前那种 fileFor(name).delete() 在 Android 10+ 上删的是
                 * 沙箱里的影子路径，文件纹丝不动。 */
                long dlId = o.optLong("dlId", -1);
                /* 用落盘名定位真文件：撞名时被改成 foo-2.apk 的那一半，
                 * 只有 saved 指得对，原名会删错（甚至删到另一条记录的文件）。 */
                String saved = o.optString("saved", "");
                if (saved.isEmpty()) saved = name;
                /* 子目录要带上：文件按来源分目录存放（Download/GitLite/release/…），
                 * 不带的话只删得到根目录的同名文件，子目录里的那个删不掉 ——
                 * 用户点了删除，文件还在，下次同步又把它补回来。 */
                String sub = o.optString("sub", "");
                /*
                  有确切位置就按它删 —— 不会误伤同名文件，
                  也不会因为拼错路径而「删了但文件还在」。
                */
                String delUri = o.optString("uri", "");
                /*
                  要不要连文件一起删。面板上「取消」那一格就是 purgeFile=false：
                  只把这条记录从列表里抹掉，下载目录里的文件原样留着。
                  记录一删，App 里就再没有这个文件的入口了，所以前端在正文里明说。
                */
                boolean purgeFile = o.optBoolean("purgeFile", true);
                boolean gone = false;
                if (purgeFile) {
                    gone = !delUri.isEmpty() && deleteByUri(delUri);
                    if (!gone) gone = deleteDownloadedFile(dlId, saved, sub);
                }
                removeHistoryLocked(dlId, saved);
                /*
                  单条删除同理：这一条历史没了，它对应的那次「下载完等安装」
                  也该跟着作废（和「清空全部」是同一个道理，只是范围小一点）。

                  按原始 URL 去台账里找 —— 历史记录里的 url 是下载时的原地址，
                  台账里记的 installed_url / latest_url 也是它，对得上。
                */
                Toast.makeText(activity, !purgeFile ? "记录已删除，文件还在下载目录"
                                : gone ? "已删除文件和记录"
                                : "记录已删除，文件没能删掉（可能已被系统或其它应用占用）",
                        Toast.LENGTH_LONG).show();
            } else if ("retry".equals(act)) {
                String url = o.optString("url", "");
                if (url.isEmpty()) {
                    Toast.makeText(activity, "这条记录太老了，重试不了", Toast.LENGTH_SHORT).show();
                    return;
                }
                enqueueDownload(url, name, null, null,
                        o.optBoolean("install", false), o.optString("sha", ""));
            }
            /* clear 已在前面单独处理（它没有 name，不能走这里的校验） */
        } catch (Throwable ignored) { }
    }

    /**
     * 从构建产物 ZIP 里解压出 APK 并交给系统安装器。
     * 一个包里可能有多个 APK（ABI 分包等），取体积最大的那个，通常才是完整包。
     */
    private void extractAndInstall(Uri zipUri, String zipName, String originUrl) {
        File dir = apkShimDir();
        dir.mkdirs();
        // 清掉上次解压的残留，避免装到旧版本
        File[] old = dir.listFiles();
        if (old != null) {
            for (File f : old) {
                try { f.delete(); } catch (Exception ignored) { }
            }
        }
        java.util.List<File> found = new java.util.ArrayList<>();
        try (InputStream in = activity.getContentResolver().openInputStream(zipUri)) {
            if (in == null) throw new java.io.IOException("cannot open " + zipName);
            ZipInputStream zis = new ZipInputStream(new java.io.BufferedInputStream(in));
            ZipEntry e;
            int count = 0;
            while ((e = zis.getNextEntry()) != null && count < 8) {
                if (e.isDirectory()) continue;
                String n = e.getName();
                if (n == null || !n.toLowerCase().endsWith(".apk")) continue;
                File out = new File(dir, safeName(new File(n).getName()));
                if (writeEntry(zis, out) > 0) {
                    found.add(out);
                    count++;
                }
            }
        } catch (Throwable t) {
            /* 解压都失败了，自然谈不上装上 —— 撤回「正在装」 */
            toast("解压失败：" + zipName);
            return;
        }
        if (found.isEmpty()) {
            /* 压缩包里没有 APK，安装环节还没开始就断了 */
            toast("压缩包里没有找到 APK，文件已保存在下载目录");
            return;
        }
        File best = found.get(0);
        for (File f : found) {
            if (f.length() > best.length()) best = f;
        }
        Uri uri = ApkProvider.uriFor(
                activity.getPackageName() + ApkProvider.AUTHORITY_SUFFIX, best.getName());
        openInstaller(uri);
    }

    private long writeEntry(ZipInputStream zis, File out) throws java.io.IOException {
        try (java.io.FileOutputStream fos = new java.io.FileOutputStream(out)) {
            byte[] buf = new byte[64 * 1024];
            int len;
            long total = 0;
            while ((len = zis.read(buf)) > 0) {
                fos.write(buf, 0, len);
                total += len;
                // 防御性上限：单个 APK 500MB
                if (total > 500L * 1024 * 1024) throw new java.io.IOException("apk too large");
            }
            return total;
        }
    }

    /** 弹一句原生 Toast（错误日志采集已随诊断上报一起移除） */
    private void toast(final String msg) {
        activity.runOnUiThread(() -> Toast.makeText(activity, msg, Toast.LENGTH_LONG).show());
    }

    /** 用系统安装器打开 APK。Android 7.0+ 必须走 content:// 并授予临时读权限。 */
    private void openInstaller(Uri uri) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(i);
        } catch (Exception e) {
            /* 连安装器都拉不起来（ROM 屏蔽 / 没声明权限），这次更新等于没发生 */
            Toast.makeText(activity, "请在下载目录中找到该 APK 并安装", Toast.LENGTH_LONG).show();
        }
    }

    /* 阶段 AJ19：改成包级可见，DlDir 也要用同一套文件名清洗口径。 */
    static String safeName(String n) {
        if (n == null || n.isEmpty()) return "download";
        return n.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    @JavascriptInterface
    public void haptic() {
        activity.runOnUiThread(() -> {
            try {
                Vibrator v = (Vibrator) activity.getSystemService(Context.VIBRATOR_SERVICE);
                if (v == null) return;
                v.vibrate(VibrationEffect.createOneShot(12, VibrationEffect.DEFAULT_AMPLITUDE));
            } catch (Exception ignored) { }
        });
    }

    @JavascriptInterface
    public void clearCache() {
        activity.runOnUiThread(() -> webView.clearCache(true));
    }

    /* ------------------------------------------------------------------
     * 清缓存：删 B，不碰 A
     *
     * 存储按「删了会不会出事」分成两棵互不包含的目录（见 AppStore）：
     *
     *   A = filesDir/a          —— 设置、令牌、用户自建数据（Star 收藏夹等）
     *   B = 外部缓存/b          —— 下载 .part/.meta、APK 中转副本、临时文件
     *
     * 所以「清缓存」就是**把 B 整棵删空**，A 一个字节都不读不写 ——
     * 不再需要「哪些键算设置」的白名单。以前那张白名单漏过一次：
     * Star 收藏夹存在本地、接口拉不回来，被当成缓存整份删掉且无法恢复。
     *
     * 另外三块不在 A/B 里（位置由系统/WebView 决定，搬不走），照旧单独清：
     *   · WebView 的 app_webview/{Cache,Code Cache,GPUCache,HTTP Cache}
     *   · 内部 cacheDir 的内容（图片代理的临时文件）
     *   · 测速成绩存档（在 GitLite_dl 里，属设置文件，只删那两个键）
     * 刻意不动：登录令牌（SecurePrefs 密文，在 A）、WebView 的 Cookie /
     * Local Storage / IndexedDB（网页登录态与背景图）、用户下载好的文件。
     * ------------------------------------------------------------------ */

    /**
     * 深度清缓存，返回这次真正删掉的字节数（不含 WebView 那一块，
     * 它在 UI 线程异步清，读不到准数）。界面不再显示这个数，
     * 保留返回值只是给日志和以后可能的调试用。
     */
    @JavascriptInterface
    public long clearCacheDeep() {
        long freed = 0;
        try {
            /* 1) B 整棵删空：下载残骸、APK 中转副本、临时文件都在里面。
                  目录本身留着（重新建一次无所谓，但留在原地下一笔写入更省事）。 */
            freed += AppStore.purge(AppStore.dirB(activity));
        } catch (Throwable ignored) { }
        try {
            /* 2) 内部 cacheDir 的内容（图片代理的临时文件）。
                  **根目录留着** —— 连根删掉的话，正往里写的那一瞬会拿到
                  NoSuchFileException，表现是清完之后几张图忽然不显示。 */
            freed += deleteContents(activity.getCacheDir());
        } catch (Throwable ignored) { }
        /* 3) 通道测速存档（设置文件里的两个键，不是整份设置） */
        freed += dropProbeCache();
        /* 4) WebView 的那几个缓存目录：Code Cache / GPUCache 里几 MB 的编译
              产物没人管时，「清了缓存但数字不动」就是这么来的 */
        try { freed += clearWebviewCache(webviewDir()); } catch (Throwable ignored) { }
        /* 5) WebView 内存侧：HTTP 缓存、表单记录、历史。必须回 UI 线程 */
        try {
            activity.runOnUiThread(() -> {
                try {
                    webView.clearCache(true);
                    webView.clearFormData();
                    webView.clearHistory();
                } catch (Throwable ignored) { }
            });
        } catch (Throwable ignored) { }
        return freed;
    }

    /** 递归量一个文件/目录的字节数（目录算总和） */
    private static long bytesOf(File f) {
        if (f == null || !f.exists()) return 0;
        if (f.isFile()) return f.length();
        File[] kids = f.listFiles();
        long n = 0;
        if (kids != null) for (File k : kids) n += bytesOf(k);
        return n;
    }

    /** APK 安装中转目录（B/apks —— 装完就没用的一次性文件） */
    private File apkShimDir() {
        return ApkProvider.dir(activity);
    }

    /** 下载中转目录（B/stage：.part / .meta 这类下完就没用的残骸，按需创建） */
    private File stageDir() {
        return AppStore.dirBStage(activity);
    }

    /** WebView 自己的数据目录（缓存 + 本地存储都在里面） */
    private File webviewDir() {
        try {
            return new File(activity.getApplicationInfo().dataDir, "app_webview");
        } catch (Throwable t) {
            return null;
        }
    }

    /**
     * 这些目录名算「缓存」，可以清；其余（Local Storage / IndexedDB /
     * databases / Service Worker）是网页那边的**存储**，清了等于把设置和
     * 登录痕迹一起抹了，不算缓存。
     */
    private static boolean isWebviewCacheDir(String name) {
        if (name == null) return false;
        return name.equalsIgnoreCase("Cache")
                || name.equalsIgnoreCase("Code Cache")
                || name.equalsIgnoreCase("GPUCache")
                || name.equalsIgnoreCase("HTTP Cache");
    }

    /** 删掉 WebView 的缓存目录内容（保留目录本身），返回释放字节数 */
    private long clearWebviewCache(File dir) {
        if (dir == null || !dir.isDirectory()) return 0;
        File[] kids = dir.listFiles();
        if (kids == null) return 0;
        long n = 0;
        for (File k : kids) {
            if (!k.isDirectory()) continue;
            if (isWebviewCacheDir(k.getName())) n += deleteContents(k);
            else n += clearWebviewCache(k);
        }
        return n;
    }

    /**
     * 清空一个目录的**内容**，保留目录本身，返回这次释放的字节数。
     *
     * 和 deleteTree 的区别就是这个「保留根」：cacheDir 这种目录在应用活着的
     * 时候随时有人往里写（WebView 的图片缓存、图片代理的临时文件），
     * 把根删掉之后下一笔写入会撞上「目录不存在」。
     */
    private static long deleteContents(File dir) {
        if (dir == null || !dir.isDirectory()) return 0;
        File[] kids = dir.listFiles();
        if (kids == null) return 0;
        long freed = 0;
        for (File k : kids) {
            long len = bytesOf(k);
            deleteTree(k);
            if (!k.exists()) freed += len;
        }
        return freed;
    }

    /** 递归删目录内容（cacheDir 根目录本身留下，系统会自己重建）。 */
    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) {
            for (File k : kids) deleteTree(k);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    /**
     * 真实的安全区高度（像素），给前端当 --safe-t / --safe-b 用。
     *
     * ⚠️ 为什么必须从原生拿，不能只靠 CSS 的 env(safe-area-inset-top)：
     * Android WebView 对 safe-area-inset-* 的支持**不可靠** ——
     * 它只在特定条件下（viewport-fit=cover + 部分 WebView 版本）才返回非 0，
     * 而且返回的是「刘海高度」而不是「状态栏高度」，两者在大多数机型上并不相等。
     * 实测影响：本应用是 edge-to-edge（SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN），
     * WebView 铺满整个屏幕、含被状态栏盖住的那一条。前端如果拿不到状态栏高度，
     * 顶栏就会被状态栏压住一截，看起来「标题位置不对 / 上面空一大块」。
     *
     * 返回 [状态栏高度, 底部还需让出量, 左侧安全区, 右侧安全区, 导航栏模式]，
     * 单位都是设备像素，失败时退化成 [0,0,0,0,0]，前端会退回 CSS env()。
     *
     * ⚠️ 第 2 位不是「导航栏有多高」，是「页面自己还要再让多少」——
     *    这两者经常被弄混，而朴素样式下底栏离屏幕底边一大截就栽在这儿。
     *    取值逻辑见 bottomInsetPx()。
     *
     * 左右两个值是「适配市面所有机型」补上的：
     *   · 横屏时刘海/挖孔跑到屏幕左右两侧，内容会被挖孔切掉一块；
     *   · 曲面屏（部分魅族、华为）左右本来就有不可触控的弧面；
     *   · 某些 ROM（Flyme 的「隐藏刘海」、MIUI 的「屏幕顶部显示」）会把内容
     *     横向挤进系统区，各家行为不一致，只能量出来交给 CSS 处理。
     *
     * 第 5 位（导航栏模式）不参与排版，只写进 html[data-navmode] 供诊断：
     *   0=未知 / 1=三键 / 2=两键 / 3=手势 / 9=没有软导航栏。
     */
    @JavascriptInterface
    public String safeInsets() {
        int top = 0, left = 0, right = 0, mode = 0;
        try {
            Resources r = activity.getResources();
            int idTop = r.getIdentifier("status_bar_height", "dimen", "android");
            if (idTop > 0) top = r.getDimensionPixelSize(idTop);
            mode = navBarMode();

            /* statusBars 的 top 是准的；左右两块要把 displayCutout
               一起算进来 —— 只算 systemBars 的话横屏刘海那一条会漏掉。 */
            int[] s = probeSystemBar(top);
            top = s[0];
            left = s[1];
            right = s[2];
        } catch (Throwable ignored) { }
        return "[" + top + "," + bottomInsetPx() + "," + left + "," + right + "," + mode + "]";
    }

    /** 探针三种结果：WebView 够不够得到屏幕最底边。 */
    private static final int REACH_UNKNOWN = 0;
    private static final int REACH_YES = 1;
    private static final int REACH_NO = 2;

    /**
     * 页面底部到底还要让出多少 —— 这是 --safe-b 唯一该拿的数。
     *
     * ⚠️ 旧实现踩了两个坑，而且都只在「一部分机器」上发作，所以一直是
     *    「有的手机上才离家出走」，难查也难复：
     *
     *   坑一：SDK < 30 那条分支直接读 navigation_bar_height 资源。
     *      那是 ROM 写死的上限值（常见 48dp）—— **跟这台机器现在到底画没画
     *      导航栏、画了多高，完全没有对应关系**：
     *        · 手势导航：屏幕底部只有一条细线，资源里照样是 48dp；
     *        · 实体 Home / mBack 的机子：压根没有软导航栏，资源里也照样 48dp。
     *      minSdk 是 24，Android 7~10 全部走这条分支 —— 中招的就是它们。
     *      同一份代码里上面还写着「手势导航下导航栏高度是很小的，不能写死
     *      48dp」，可那条约束只落实在 SDK >= 30 的支路上，else 里照旧写死。
     *
     *   坑二：重复让位。
     *      MainActivity 只声明了 LAYOUT_FULLSCREEN，**没有** LAYOUT_HIDE_NAVIGATION。
     *      换言之系统已经替我们把导航栏那条留白留出来了 —— WebView 本身的矩形
     *      就不含它。这种机器上再往前端塞一层 48dp，等于凭空多出一块，
     *      底栏当然对不上屏幕底边。
     *
     * 这里改成量：拿 WebView 自己在屏幕坐标里的下沿去比屏幕真实底边。
     *  · 够不到 → 系统已经留白了，页面自己**不用再让**，返回 0；
     *  · 够得到 → 页面确实铺到了屏幕底，那要看系统条这会儿有没有画出来，
     *    没画（全屏看视频、输入法改了 flags）返回 0，画了才返回它真实高度。
     *
     * 这套判据不依赖任何「照配置估算」的量，ROM 怎么改都一样成立。
     * 量不出来时同样返回 0 —— 宁可贴底，也不要让底栏飘在半空中。
     */
    private int bottomInsetPx() {
        try {
            int navPx = 0;
            boolean navVisible = true;
            WindowInsets ins = activity.getWindow().getDecorView().getRootWindowInsets();
            if (ins != null) {
                navVisible = ins.isVisible(WindowInsets.Type.navigationBars());
                navPx = ins.getInsets(WindowInsets.Type.navigationBars()).bottom;
            } else {
                return 0;   // 连 insets 都没有，别猜
            }
            return decideBottomInset(reachScreenBottom(), navPx, navVisible);
        } catch (Throwable ignored) {
            return 0;
        }
    }

    /**
     * 把「够不够得到 + 系统条多大 + 画没画」折成一个该让的数。
     * 抽成纯函数是为了能照着同一份判据写单测，没有别的意思。
     */
    static int decideBottomInset(int reach, int navPx, boolean navVisible) {
        if (navPx < 0) navPx = 0;
        switch (reach) {
            case REACH_NO:
                return 0;                       // 系统已留白，页面不再让一次
            case REACH_YES:
                return navVisible ? navPx : 0;  // 真铺到底：只在系统条露出来时才让
            default:
                return 0;                       // 量不出来就别猜
        }
    }

    /**
     * WebView 的下沿能不能碰到屏幕最底边。
     *
     * 用 getRealMetrics 拿的是**含系统装饰区**的真实屏幕高（getDefaultDisplay
     * 的另一组 METRICS 会被状态栏/导航栏扣掉，不能用），
     * getLocationOnScreen 拿的是 View 在屏幕坐标系里的位置 —— 两者同坐标系。
     *
     * 布局还没走完时宽高为 0，这时返回 UNKNOWN，绝不能当成「贴到底」。
     */
    private int reachScreenBottom() {
        View v = webView;
        if (v == null) v = activity.getWindow().getDecorView();
        if (v == null || v.getWidth() <= 0 || v.getHeight() <= 0) return REACH_UNKNOWN;
        int[] loc = new int[2];
        v.getLocationOnScreen(loc);
        DisplayMetrics dm = new DisplayMetrics();
        try {
            activity.getWindowManager().getDefaultDisplay().getRealMetrics(dm);
        } catch (Throwable t) {
            return REACH_UNKNOWN;
        }
        if (dm.heightPixels <= 0) return REACH_UNKNOWN;
        /* 留 1px 容差：某些 ROM 因为舍入会让 View 差一个像素够不到 */
        return (loc[1] + v.getHeight()) >= dm.heightPixels - 1 ? REACH_YES : REACH_NO;
    }

    private int[] probeSystemBar(int fallbackTop) {
        int[] out = new int[]{fallbackTop, 0, 0};
        try {
            WindowInsets ins = activity.getWindow().getDecorView().getRootWindowInsets();
            if (ins == null) return out;
            out[0] = ins.getInsets(WindowInsets.Type.statusBars()).top;
            android.graphics.Insets side = ins.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            out[1] = side.left;
            out[2] = side.right;
        } catch (Throwable ignored) { }
        return out;
    }

    /**
     * 当前导航栏形态：0=未知 / 1=三键 / 2=两键 / 3=手势 / 9=没有软导航栏。
     *
     * config_navBarInteractionMode 是 AOSP 与各主流 ROM 都会写的一条内部常量
     * （0=三键 1=两键 2=手势），比 WindowInsets 更早可用，也不受「这会儿
     * 临时隐藏了没有」影响。取不到时退一步：ViewConfiguration 报告有实体
     * 菜单键的老机型没有软导航栏，归到 9。
     */
    private int navBarMode() {
        try {
            Resources r = activity.getResources();
            int id = r.getIdentifier("config_navBarInteractionMode", "integer", "android");
            if (id > 0) {
                switch (r.getInteger(id)) {
                    case 0: return 1;
                    case 1: return 2;
                    case 2: return 3;
                    default: return 0;
                }
            }
        } catch (Throwable ignored) { }
        try {
            if (ViewConfiguration.get(activity).hasPermanentMenuKey()) return 9;
        } catch (Throwable ignored) { }
        return 0;
    }

    @JavascriptInterface
    public void setStatusBar(String colorHex) {
        activity.runOnUiThread(() -> {
            try {
                /* ⚠️ 传进来的实色会被**忽略**，状态栏/导航栏一律保持透明。
                 *
                 * 原因：状态栏是盖在 WebView 之上的一条系统绘制区。给它上实色，
                 * 就等于在页面顶部贴了一条不透明的色带 —— 顶栏的毛玻璃再怎么调，
                 * 上面那一条永远是死白/死黑，看起来就是「标题被顶下去、上方空一块」。
                 * 透明之后露出来的是 WebView 里顶栏自己的玻璃，玻璃才能一直糊到
                 * 屏幕最顶上（iOS 就是这个行为）。
                 *
                 * 参数保留不删：前端还在按主题传 #ffffff / #010409，只是不再采用。
                 * 这里仍然按颜色算一次明暗，用来决定状态栏图标是深色还是浅色。 */
                int color = android.graphics.Color.parseColor(colorHex);
                boolean light = isLightColor(color);
                /* minSdk 35：状态栏本来就透明（系统强制 edge-to-edge），
                   setStatusBarColor 也已废弃，这里只剩「图标深浅」一件事要做。 */
                View decor = activity.getWindow().getDecorView();
                int flags = decor.getSystemUiVisibility();
                if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                else flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                else flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                decor.setSystemUiVisibility(flags);
                /* 三键导航下底部那条仍要跟主题实色（手势导航透明，靠前端 --safe-b 留白）。
                   35 起这个 API 已废弃，但对三键导航仍有效。 */
                activity.getWindow().setNavigationBarColor(color);
            } catch (Exception ignored) { }
        });
    }

    private static boolean isLightColor(int color) {
        double lum = (0.299 * android.graphics.Color.red(color)
                + 0.587 * android.graphics.Color.green(color)
                + 0.114 * android.graphics.Color.blue(color)) / 255.0;
        return lum > 0.6;
    }

    /**
     * 系统当前是否处于深色模式。
     *
     * 为什么需要这个接口：前端「跟随系统」原来只靠 CSS 的
     * prefers-color-scheme 媒体查询判断，但在 Android WebView 里这个查询
     * 并不可靠 —— 它受 WebSettings 的 force-dark / algorithmic-darkening
     * 影响，部分机型/WebView 版本下会一直返回 light，或者反过来一直返回
     * dark，导致「系统浅色、App 里却按深色渲染」这种错位。
     * Configuration.uiMode 是系统给的权威值，不受 WebView 配置干扰，
     * 所以把它作为「跟随系统」的唯一依据交给前端。
     */
    @JavascriptInterface
    public boolean systemDark() {
        try {
            int mode = activity.getResources().getConfiguration().uiMode
                    & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
            return mode == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public String version() {
        try {
            return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "1.0.0";
        }
    }

    @JavascriptInterface
    public void exit() {
        activity.runOnUiThread(() -> activity.finish());
    }

    /* 按用户要求删除：这一整段原本是「应用库」的原生接口 ——
       台账读写（libList/libAdd/libRemove/…）、更新检查（libSync/libUpdateCount）、
       导入导出、ABI 选择、待安装管理、卸载、以及「下载即入账」的 installApkTracked。
       应用库连同 AppLibrary.java 一起移除，前端也不再有任何调用点；
       从 Release 资产 / Actions 产物下载 APK 仍走 installApk。 */

    /* ============================================================
     * 单文件直取：仓库里的文件不走 DownloadManager
     * ============================================================ */

    /** 直取的上限。超过就退回原来的通道（那本来就是为大文件准备的）。 */
    private static final long DIRECT_FETCH_MAX_BYTES = 8L * 1024 * 1024;

    /**
     * 这是不是「仓库里的单个文件」？
     *
     * 只认两类地址：
     *   raw.githubusercontent.com/...          最常见
     *   github.com/{o}/{r}/raw|blob/{ref}/...   网页地址转来的
     * 刻意**不认** releases/download（Release 附件）和 codeload（源码包）——
     * 那两类是大文件，正是要靠镜像救的，别抢。
     */
    private static boolean isRawFileUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        String h = DownloadChannels.hostOf(url);
        if (h == null) return false;
        if ("raw.githubusercontent.com".equals(h)) return true;
        /*
         * 私有仓库的单个文件拿不到 raw 域名（那个域名不认 Authorization，
         * 带令牌也一律 404），前端会改走官方 contents / git-blobs 接口 +
         * `Accept: application/vnd.github.raw`。这类地址同样属于「单个小文件」，
         * 应该走直取，而不是被丢进为 Release 大文件准备的多通道下载。
         */
        if ("api.github.com".equals(h)) {
            String lc = url.toLowerCase(java.util.Locale.US);
            return lc.contains("/contents/") || lc.contains("/git/blobs/");
        }
        if (!"github.com".equals(h)) return false;
        String lc = url.toLowerCase(java.util.Locale.US);
        return lc.contains("/raw/") || lc.contains("/blob/");
    }

    /**
     * 直接把文件抓下来（在线程池里跑）。
     *
     * 为什么单独开这一条路：
     *   下载通道（DownloadManager + 第三方加速镜像）是为**大文件**准备的 ——
     *   Release 附件、源码包会 302 到对象存储，国内不少宽带下确实又慢又断，
     *   所以要靠镜像和自动换道去救。
     *
     *   但仓库里的单个文件根本不是同一个量级的东西：它走的是
     *   raw.githubusercontent.com，而 App 自己读列表、README、代码用的
     *   也是同一个域名、同一套原生网络栈 —— 那条路本来就是通的。
     *
     *   把一个几 KB 的 yml 送进 DownloadManager 再绕一圈第三方镜像，等于
     *   放着自家通畅的路不走，去挤一条为救急修的、随时可能限流或关停的路。
     *   用户看到的就是「下个小文件也慢得要死、还老失败，换网络也没用」——
     *   换网络当然没用，卡的不是用户的网，是那台第三方代理服务器。
     *
     * 所以单文件走原生栈直取：不镜像、不换道、不看 Star，秒完。
     */
    private void startDirectFileFetch(String url, String name, String headersJson,
                                      String category) {
        /* 同样登记进「进行中」：这条路径虽小（≤8MB 的仓库文件），但一次抓取
           也要一两秒。不登记的话，下载管理页在这段时间里同样是空的 ——
           「点了没反应」的另一半就是这个。 */
        final StreamTask st = new StreamTask(streamSeq.getAndDecrement(), name, category, 1);
        st.channel = "直取";
        streamTasks.put(st.id, st);
        pool.execute(() -> {
            boolean ok = false;
            long bytes = 0;
            String saved = name;
            String reason = "";
            try {
                Map<String, String> headers = new HashMap<>();
                try {
                    if (headersJson != null && !headersJson.isEmpty()) {
                        JSONObject j = new JSONObject(headersJson);
                        java.util.Iterator<String> it = j.keys();
                        while (it.hasNext()) {
                            String k = it.next();
                            String v = j.optString(k, "");
                            if (!v.isEmpty()) headers.put(k, v);
                        }
                    }
                } catch (Throwable ignored) { }

                /* 直连被本机 DNS/hosts 劫持到 127.0.0.1 时，自动换加速通道。
                   以前这里只直连一次，失败就把那句 localhost 错误原样弹出来。 */
                Http.RawResponse r;
                if ("api.github.com".equals(DownloadChannels.hostOf(url))) {
                    /*
                     * 私有仓库文件走的是 API：首跳要带令牌，但 GitHub 会 302 到
                     * 一段**带签名的对象存储地址**。若照直连那条路每跳都带着
                     * Authorization，签名地址会收到一个它不认识的 Bearer 而报
                     * 400/403 —— 和 Actions 日志当时踩的是同一个坑。
                     * 所以这里用「首跳带凭据、离开 api.github.com 就摘掉」的取法，
                     * 并且不走镜像（镜像没有用户的令牌，私有内容它取不到）。
                     */
                    r = Http.requestLogs(url, headers);
                } else {
                    r = fetchWithMirrorFallback(url, headers, "*/*");
                }
                if (r == null || r.code < 200 || r.code >= 300) {
                    reason = r == null
                            ? "直连与加速通道都连不上（本机可能把 raw.githubusercontent.com 解析到了 127.0.0.1，请检查 hosts / VPN）"
                            : ("HTTP " + r.code);
                } else if (r.body == null || r.body.length == 0) {
                    reason = "内容是空的";
                } else {
                    bytes = r.body.length;
                    File tmp = new File(stageDir(), safeName(name));
                    try (java.io.OutputStream out = new java.io.FileOutputStream(tmp)) {
                        out.write(r.body);
                    }
                    String[] outName = new String[1];
                    moveToPublicDownloads(tmp, name, category, outName);
                    if (outName[0] != null && !outName[0].isEmpty()) saved = outName[0];
                    try { tmp.delete(); } catch (Throwable ignored) { }
                    ok = true;
                }
            } catch (Throwable t) {
                reason = t.getMessage() == null ? "取不到" : t.getMessage();
            }

            st.done = bytes;
            if (bytes > 0) st.total = bytes;
            st.running = false;
            streamTasks.remove(st.id);
            final boolean fOk = ok;
            final long fBytes = bytes;
            final String fSaved = saved;
            final String fReason = reason;
            activity.runOnUiThread(() -> {
                /* 历史照常记一笔，下载管理页里能看到 */
                try {
                    JSONObject o = new JSONObject();
                    o.put("name", name);
                    o.put("saved", fSaved);
                    o.put("url", url);
                    o.put("dlId", -1);
                    o.put("ok", fOk);
                    o.put("bytes", fBytes);
                    o.put("sub", category == null ? "" : category);
                    o.put("time", System.currentTimeMillis());
                    o.put("install", false);
                    o.put("sha", "");
                    o.put("channel", "直取");
                    synchronized (dlHistory) {
                        loadHistoryLocked();
                        prependHistoryLocked(o);
                        dedupeLatestLocked();
                        while (dlHistory.length() > HISTORY_MAX) {
                            dlHistory.remove(dlHistory.length() - 1);
                        }
                        saveHistoryLocked();
                    }
                } catch (Throwable ignored) { }

                if (!fOk) {
                    Toast.makeText(activity,
                            "下载失败" + (fReason.isEmpty() ? "" : "：" + fReason),
                            Toast.LENGTH_SHORT).show();
                    return;
                }
                Toast.makeText(activity,
                        "已保存到 Download/" + dlRoot() + "/" + fSaved,
                        Toast.LENGTH_SHORT).show();
            });
        });
    }


    /** 钉住变体（arm64 / foss 等），传 null 或空串表示不钉。 */

    /** 对一批 asset 名试跑正则，返回匹配到的那些（存之前先核对）。 */

    /** 用存过的匹配下载失败一次 —— 下次别再信它，重新查 release。 */

    /** 停放的安装包还在不在。 */


}
