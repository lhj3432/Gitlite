package com.githublite.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;

/**
 * 「主题外观」在原生侧的读法与落地。
 *
 * <p>设置页那一项是前端存的：`hub_prefs` 里一条 `gh_settings` JSON 的 `theme` 字段，
 * 取值 `auto` / `light` / `dark`。内置浏览器（{@link WebViewActivity}）是纯原生页面，
 * 需要把同一个选择翻译成两件事：
 *
 * <ol>
 *   <li><b>Activity 的 {@code Configuration.uiMode}</b> —— WebView 靠它决定
 *       {@code prefers-color-scheme} 命中哪一支。github.com 自己有深色皮肤，
 *       命中了就直接用它的配色，不用事后反色；</li>
 *   <li><b>页面底色</b> —— 首帧之前窗口、容器、WebView 先铺这个色，
 *       深色下不会先闪一片白再变黑。</li>
 * </ol>
 */
final class Theme {

    /** 前端 Store 的落盘位置：hub_prefs 里的一条 JSON 字符串 */
    private static final String PREFS = "hub_prefs";
    private static final String SETTINGS_KEY = "gh_settings";
    private static final String KEY = "theme";

    /** 页面底色：深色取 github.com 自己的 --bgColor-default，浅色纯白 */
    static final int PAGE_DARK = 0xFF0D1117;
    static final int PAGE_LIGHT = 0xFFFFFFFF;
    /** 顶栏的「面」基底：与前端 --surface 同源（浅色白纱 / 深色 #323234） */
    static final int SURFACE_DARK = 0xFF323234;
    static final int SURFACE_LIGHT = 0xFFFFFFFF;
    /** 顶栏正文：浅色用 GitHub 的 fg.default，深色用 fg.muted 的上一档 */
    static final int FG_DARK = 0xFFE6EDF3;
    static final int FG_LIGHT = 0xFF1F2328;
    /** 地址行 / 提示文字：两档都取 muted */
    static final int URL_DARK = 0xFF8B949E;
    static final int URL_LIGHT = 0xFF57606A;
    /** 顶栏与网页之间的那根发丝线（前端 --border） */
    static final int LINE_DARK = 0x33FFFFFF;
    static final int LINE_LIGHT = 0x1A000000;

    private Theme() {
    }

    /** auto / light / dark；读不到（老存档、坏 JSON）一律按 auto */
    static String mode(Context c) {
        try {
            SharedPreferences sp = AppStore.prefs(c, PREFS);
            String raw = sp.getString(SETTINGS_KEY, null);
            if (raw != null && !raw.isEmpty()) {
                String v = new org.json.JSONObject(raw).optString(KEY, "auto");
                if ("dark".equals(v) || "light".equals(v)) return v;
            }
        } catch (Throwable ignored) { }
        return "auto";
    }

    /**
     * 界面语言：`zh` / `en`。
     *
     * <p>它和主题不在同一个键里 —— 前端 `I18n` 把语言单独存在 `gh_lang`
     * （空串 = 跟随系统，见 i18n.js 的 STORE_KEY），所以这里单独读一条，
     * 没读过（或存的是空串）就按系统语言归一，规则与前端 fromSystem() 一致：
     * 只有 en 归 en，其余一律 zh。
     */
    static String lang(Context c) {
        try {
            String v = AppStore.prefs(c, PREFS).getString("gh_lang", "");
            if ("zh".equals(v) || "en".equals(v)) return v;
        } catch (Throwable ignored) { }
        try {
            String l = java.util.Locale.getDefault().getLanguage();
            if (l != null && l.toLowerCase(java.util.Locale.US).startsWith("en")) return "en";
        } catch (Throwable ignored) { }
        return "zh";
    }

    /** 当前是否深色：显式选择优先，auto 才看系统 */
    static boolean isDark(Context c) {
        String m = mode(c);
        if ("dark".equals(m)) return true;
        if ("light".equals(m)) return false;
        try {
            return (c.getResources().getConfiguration().uiMode
                    & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        } catch (Throwable ignored) {
            return false;
        }
    }

    static int pageBg(Context c) {
        return isDark(c) ? PAGE_DARK : PAGE_LIGHT;
    }

    static int fgColor(Context c) {
        return isDark(c) ? FG_DARK : FG_LIGHT;
    }

    static int urlColor(Context c) {
        return isDark(c) ? URL_DARK : URL_LIGHT;
    }

    static int lineColor(Context c) {
        return isDark(c) ? LINE_DARK : LINE_LIGHT;
    }

    /**
     * 全局透明度（设置页那根滑块）的原始值 t：0 = 完全不透明，1 = 完全透明。
     *
     * <p>前端存在 `gh_settings` 的 `surface_t`；老存档是倍率 `surface_k`（1 = 老默认），
     * 换算规则与 `app.js` 的 `surfaceT()` 逐字一致 —— 两个页面读同一个数，
     * 不能各算各的，否则前端 42% 而浏览器顶栏 58%。
     */
    static float surfaceT(Context c) {
        try {
            SharedPreferences sp = AppStore.prefs(c, PREFS);
            String raw = sp.getString(SETTINGS_KEY, null);
            org.json.JSONObject o = (raw == null || raw.isEmpty())
                    ? new org.json.JSONObject() : new org.json.JSONObject(raw);
            float t = (float) o.optDouble("surface_t", Double.NaN);
            if (!Float.isNaN(t)) return Math.min(1f, Math.max(0f, t));
            float k = (float) o.optDouble("surface_k", Double.NaN);
            if (!Float.isNaN(k) && k > 0) return Math.min(1f, Math.max(0f, 1f - 0.58f * k));
        } catch (Throwable ignored) { }
        return 0.42f;                      // 与 App.SURFACE_T_DEF 同一个默认
    }

    /**
     * 顶栏底色：面基底 × 浓度（1 - t）。
     *
     * <p>和前端 `--surface: rgba(255,255,255, var(--surface-a))` 一个意思：
     * 浓度拉满就是实心面，拉到底就只剩底下那层壁纸/页面色。
     * 浅色基底恒为白、深色基底 #323234，与 app.css 里两支令牌取同一组值。
     */
    static int barBg(Context c) {
        boolean dark = isDark(c);
        int base = dark ? SURFACE_DARK : SURFACE_LIGHT;
        int a = Math.round((1f - surfaceT(c)) * 255f);
        a = Math.max(26, Math.min(255, a)); // 再透也留一点，不然白字直接糊在网页上
        return (a << 24) | (base & 0x00FFFFFF);
    }

    /**
     * 把应用主题钉进这个 Activity 的配置里。
     *
     * <p>为什么不能只调 {@code setAlgorithmicDarkeningAllowed}：那是「事后反色」，
     * 页面自己若有深色皮肤（github.com 就是），被反色一遍反而更花。改
     * {@code uiMode} 后 {@code prefers-color-scheme} 直接命中原生深色分支；
     * 算法深色化只用来兜住那些压根没写深色的页面（raw 文件、纯文本）。
     *
     * <p>auto 直接返回原 context —— 系统配置本身就是权威值，不再覆盖。
     */
    static Context wrap(Context base) {
        try {
            String m = mode(base);
            if ("auto".equals(m)) return base;
            int night = "dark".equals(m)
                    ? Configuration.UI_MODE_NIGHT_YES : Configuration.UI_MODE_NIGHT_NO;
            Configuration c = new Configuration(base.getResources().getConfiguration());
            c.uiMode = (c.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | night;
            return base.createConfigurationContext(c);
        } catch (Throwable t) {
            return base;
        }
    }
}
