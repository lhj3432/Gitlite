package com.githublite.app;

import android.content.Context;
import android.content.SharedPreferences;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * 应用自己的两块存储：A（删了会出事）与 B（删了没事）。
 *
 * <pre>
 *   A = {filesDir}/a              ← 设置、令牌、用户自建数据（prefs-*.json）
 *   B = {externalCacheDir}/b      ← 下载残骸、APK 中转副本、其它临时文件
 *        （外部缓存拿不到时退到 {cacheDir}/b）
 * </pre>
 *
 * 两棵树**互不包含**，也都不在对方的父目录里：「清缓存」就是把 B 整棵删掉，
 * A 一个字节都不碰，所以不需要再维护一张「哪些键要留」的白名单 ——
 * 那张白名单漏过一次（Star 收藏夹被当成缓存删了）。
 *
 * 为什么 B 放在**外部**缓存而不是内部：下载的续传文件（.part）最后要
 * 挪进公共的 Download 目录，同一挂载点才能 rename 过去；放在内部 data
 * 分区就成了跨卷复制，几百 MB 的文件要多占一份空间。
 * 系统清理缓存时也可能顺手清掉 B —— 这正是 B 的定义，无所谓。
 */
final class AppStore {

    /** A 目录名（filesDir 下） */
    private static final String DIR_A = "a";
    /** B 目录名（缓存目录下） */
    private static final String DIR_B = "b";

    private static final Map<String, SharedPreferences> PREFS = new HashMap<>();

    private AppStore() { }

    /** A：删了会出事的那棵（设置、令牌、用户自建数据） */
    static File dirA(Context ctx) {
        /* @store-ok A 这棵树的定义处，规则本体 */
        File dir = new File(ctx.getApplicationContext().getFilesDir(), DIR_A);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    /** B：删了没事的那棵（下载残骸、APK 中转副本、临时文件） */
    static File dirB(Context ctx) {
        Context app = ctx.getApplicationContext();
        File base = null;
        try { base = app.getExternalCacheDir(); } catch (Throwable ignored) { }
        if (base == null) base = app.getCacheDir();
        /* @store-ok 定义处：B 这棵树本身就是规则的一部分 */
        File dir = new File(base, DIR_B);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    /**
     * B/stage：下载中转目录（.part / .meta / 流式下载的半成品）。
     *
     * ⚠️ 必须**按需创建并自检**：`dirB()` 只建 `b` 这一层，`b/stage` 是子目录。
     * 以前各调用点直接 `new File(stageDir(), name)` 就去写 —— 清缓存把 B 的
     * 内容整棵删掉（只留 b 本身）之后，`b/stage` 就再也不存在了，于是所有
     * 走「自己写文件」那条路的下载（仓库文件、附件小文件）全部报
     * `open failed: ENOENT`，而 HTTP 明明是 200 —— 用户看到的是「通道全都失败」。
     * 外置缓存不可写时（外部存储挂载异常）退到内部 cache 下的 b/stage。
     */
    static File dirBStage(Context ctx) {
        File base = dirB(ctx);
        File s = new File(base, "stage");
        if (!s.isDirectory() && !s.mkdirs()) {
            s = new File(ctx.getCacheDir(), DIR_B + "/stage");
            if (!s.isDirectory()) s.mkdirs();
        }
        return s;
    }

    /** 一份 A 目录里的设置文件（<name>.json），同名共用一个实例 */
    static SharedPreferences prefs(Context ctx, String name) {
        return prefs(ctx, name, true);
    }

    /**
     * 同 {@link #prefs}，但可以落到 B：缓存性质的东西（图片代理授权、
     * 「上次探测结果」这类可以随时丢的）放 B，清缓存会连它一起清掉。
     */
    static SharedPreferences prefsB(Context ctx, String name) {
        return prefs(ctx, name, false);
    }

    private static SharedPreferences prefs(Context ctx, String name, boolean keep) {
        String key = (keep ? "a/" : "b/") + name;
        synchronized (PREFS) {
            SharedPreferences sp = PREFS.get(key);
            if (sp == null) {
                sp = new PrefsFile(ctx, name, keep);
                PREFS.put(key, sp);
            }
            return sp;
        }
    }

    /** 清空 B（整棵删掉内容，目录本身留着，免得下次用时还要判空） */
    static void clearB(Context ctx) {
        purge(dirB(ctx));
    }

    /**
     * 清掉老版本散落在 A/B 之外的临时目录（升级上来第一次启动调一次就够）。
     *
     * 以前这些东西各写各的：APK 中转副本在 filesDir/apks、下载残骸在
     * externalFilesDir/<下载目录名>。它们现在都搬进了 B，可老用户机器上那份
     * 还留在原地 —— 不算 A 也不算 B，既清不掉也占着「用户数据」的额度。
     * 于是这里按名删一遍；删不掉（比如正被安装器读着）就算了，下次再说。
     */
    static void dropLegacyDirs(Context ctx) {
        Context app = ctx.getApplicationContext();
        /* @store-ok 老位置清理：filesDir/apks 是 1.2.x 的 APK 中转目录，只删不读 */
        purge(new File(app.getFilesDir(), "apks"));
        try {
            File ext = app.getExternalFilesDir(null);
            if (ext != null) {
                File[] kids = ext.listFiles();
                /* 外部私有目录下除了旧的下载残骸不该有别的东西：
                   它的子项一律按残骸删（以前目录名会随「下载目录」设置变）。 */
                if (kids != null) for (File k : kids) purge(k);
            }
        } catch (Throwable ignored) { }
    }

    /**
     * 清掉「写到一半」留下的 .tmp 残骸。
     *
     * PrefsFile 与背景图都是「先写 .tmp，再 rename」：正常路径上 .tmp 会改名成
     * 正式文件，但进程在 write 之后、rename 之前被杀，就会留下
     * {@code <名字>.json.tmp}、{@code backdrop.jpg.tmp}。它们既不是设置本身
     * （不在 A 的语义里），也不在 B 里（清缓存碰不到），只能启动时扫一遍。
     *
     * .tmp 永远不是成品：正式文件在，它是废稿；正式文件不在，它是半截。都删。
     */
    static void sweepTmp(Context ctx) {
        Context app = ctx.getApplicationContext();
        sweepTmp1(dirA(app));
        /* @store-ok 老位置清理：filesDir 根上的 .tmp 残骸（1.2.x 存的），只删 */
        sweepTmp1(app.getFilesDir());
    }

    /**
     * 删掉「内置浏览器」时代留下的孤儿背景图。
     *
     * 1.3.87 之前，换背景图时会通过 setBackdrop 把同一张图再写一份到
     * {@code A/backdrop.jpg}，那份只给内置浏览器页面当底图用 —— 现在浏览器
     * 整个删了，没有任何代码读它，纯占地方（几百 KB 到几 MB）。
     * 图源本身在前端（IndexedDB），删了不影响用户当前的背景图。
     * 只删这一个确切文件名，不扫目录、不误伤别的文件。
     */
    static void dropOrphanBackdrop(Context ctx) {
        Context app = ctx.getApplicationContext();
        String[] names = {"backdrop.jpg", "backdrop.jpg.tmp"};
        File[] dirs = {dirA(app), app.getFilesDir()};
        for (File d : dirs) {
            if (d == null) continue;
            for (String n : names) {
                try {
                    File f = new File(d, n);
                    if (f.isFile()) //noinspection ResultOfMethodCallIgnored
                        f.delete();
                } catch (Throwable ignored) { }
            }
        }
    }

    private static void sweepTmp1(File dir) {
        File[] kids = dir == null ? null : dir.listFiles();
        if (kids == null) return;
        for (File k : kids) if (k.isFile() && k.getName().endsWith(".tmp")) k.delete();
    }

    /* ---------------- 文件小工具 ---------------- */

    /** 删掉目录里的全部内容（目录本身留下），返回释放的字节数 */
    static long purge(File dir) {
        if (dir == null || !dir.isDirectory()) return 0;
        File[] kids = dir.listFiles();
        if (kids == null) return 0;
        long n = 0;
        for (File k : kids) {
            if (k.isDirectory()) {
                n += purge(k);
                k.delete();
            } else {
                long len = k.length();
                if (k.delete()) n += len;
            }
        }
        return n;
    }

    static String readText(File f) throws Exception {
        FileInputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int r;
            while ((r = in.read(chunk)) > 0) buf.write(chunk, 0, r);
            return new String(buf.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            in.close();
        }
    }
}
