package com.githublite.app;

import android.app.Application;

/**
 * 最早的埋点：进程一起来就先把防护链跑一遍。
 *
 * 放在 Application 而不是 Activity 里，是为了让校验发生在任何界面出现之前 ——
 * 别人就算改了入口 Activity，这一层也还在。
 */
public class App extends Application {

    /**
     * App 当前是否在前台。
     *
     * 两步验证器的「后台常驻动态码」只在**后台**出现：
     * 用户正看着屏幕时页面上就有码，通知栏再挂一条纯属打扰 ——
     * 拉下通知栏还得先关掉它。所以前台一律撤掉、后台才挂出来。
     *
     * 放在 Application 上而不是某个 Activity：后台常驻服务、JsBridge
     * 都要读它，而这两者都不该依赖某个具体的界面实例。
     */
    static boolean sForeground = false;

    @Override
    public void onCreate() {
        super.onCreate();

        /* 错误日志 / 崩溃自记 / 诊断上报已按用户要求整体移除：
           CrashLog、LogBook、LogProvider 三个类都删了，Diag 只剩空壳。
           这里原来那三行 install 一并去掉。 */

        /* 顺手把常用域名的 DNS 解析掉。
         *
         * 首屏那几个请求都要先解析 api.github.com，运营商 DNS 动辄上百毫秒，
         * 四个域名串起来够呛。这里在后台线程提前解析并进系统缓存，
         * 等用户点开页面时基本都是白捡的。
         * 预热失败无所谓，真正的请求该解析还是会解析。 */
        Http.warmUp();
    }

    /* 原来这里还有一套「五环防护链」（Guard）：证书指纹、包名、签名、
       版本号、链签名逐环比对，任一环不过就跳强制下载页。
       这套东西在自签名包里只有坏处 —— 用户自己重签就必然被拦，
       所以 Guard.verify() 早就改成恒放行，实现留着但从没参与过运行。
       现在连同 GuardKeys、BlockedActivity（清单里根本没注册）一起删掉，
       这个类只剩「起进程时预热 DNS」。 */

    private static App sInstance;
    static App app() { return sInstance; }

    public App() { sInstance = this; }
}
