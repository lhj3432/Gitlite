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
    /** 内置浏览器顶栏：深色用 GitHub 深色卡面，浅色沿用原来的 #1F2328 */
    static final int BAR_DARK = 0xFF161B22;
    static final int BAR_LIGHT = 0xFF1F2328;
    /** 顶栏第二行的地址文字 */
    static final int URL_DARK = 0xFF8B949E;
    static final int URL_LIGHT = 0xFFB0B7BF;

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
        } catch (Throwable ignored) {
        }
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
        } catch (Throwable ignored) {
        }
        try {
            String l = java.util.Locale.getDefault().getLanguage();
            if (l != null && l.toLowerCase(java.util.Locale.US).startsWith("en")) return "en";
        } catch (Throwable ignored) {
        }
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

    static int barBg(Context c) {
        return isDark(c) ? BAR_DARK : BAR_LIGHT;
    }

    static int urlColor(Context c) {
        return isDark(c) ? URL_DARK : URL_LIGHT;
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
            Diag.caught(Diag.NATIVE, t);
            return base;
        }
    }
}
