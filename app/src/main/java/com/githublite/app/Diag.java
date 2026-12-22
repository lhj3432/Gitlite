package com.githublite.app;

import android.content.Context;
import android.content.pm.PackageManager;

/**
 * 诊断入口 —— 现在只剩一个空壳。
 *
 * <p><b>为什么还留着这个类：</b>全项目有约 150 处 {@code Diag.e / Diag.n /
 * Diag.algo / Diag.caught} 调用，分布在下载、防护链、网络、图片代理、
 * 通知轮询等各处业务代码里。按用户要求「移除错误日志诊断上报」之后，
 * 真正该消失的是<b>采集与落盘</b>（LogBook 按天写文件、LogProvider 对外暴露、
 * CrashLog 记崩溃、导出 / 分享 / 清理日志那一整套 UI），而不是这些散落在
 * 业务分支里的调用点本身。
 *
 * <p>所以这里的做法是把采集端抽空：所有方法保留签名，运行时<b>什么也不做</b>
 * —— 不写文件、不落盘、不上报、不占内存。既满足了「不再有任何错误日志」，
 * 又不用去动那 150 处业务代码（那种改法风险远大于收益，还容易踩坏下载路径）。
 */
final class Diag {

    /* 分层标签：调用点还在用这些常量拼描述，保留下来免得各处改字符串 */
    public static final String NATIVE = "原生";
    public static final String WEB    = "前端";
    public static final String NET    = "网络";
    public static final String DL     = "下载";
    public static final String SYS    = "系统";
    public static final String ALGO   = "算法";
    public static final String ENGINE = "引擎";
    public static final String SEC    = "安全";

    private Diag() { }

    /** 保留给启动流程调用（App / MainActivity 各一次）：现在什么都不做。 */
    public static void install(Context ctx) {
        // 空实现：不再建目录、不再写「启动自检」、不再探设备状态
    }

    /** 记一条问题（空实现） */
    public static void e(String layer, String what, String why, Throwable t) {
        // 空实现
    }

    /** 记一条过程（空实现） */
    public static void n(String layer, String what) {
        // 空实现
    }

    /** 算法分支留痕（空实现） */
    public static void algo(String what, String why) {
        // 空实现
    }

    /** 批量 catch 插桩用（空实现） */
    public static void caught(String layer, Throwable t) {
        // 空实现
    }

    /**
     * 系统下载组件（com.android.providers.downloads）的状态。
     *
     * 这个留着 —— 它不是日志，是「下载失败时告诉用户到底为什么」用的一句
     * 现场描述（被冻结 / 被停用 / 正常），下载失败的提示里会带出来。
     * 纯内存查询，不落任何文件。
     */
    public static String downloadManagerState(Context ctx) {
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
}
