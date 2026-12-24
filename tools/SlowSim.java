import java.io.File;
import java.lang.reflect.Method;
import java.net.URL;
import java.net.URLClassLoader;

/**
 * 「下载速度低于阈值时没有自动更换通道」—— 直接打真代码的单测。
 *
 * <p>被测的是 JsBridge 里**真正的**那个 {@code slowToSwitch()}：
 * 它不是抄一份判定逻辑出来模拟，而是用反射调类里的私有静态方法，
 * 阈值常量也由类自己那份说话（改了阈值，这里立刻跟着变）。
 *
 * <p>这样做的原因：三类下载（DownloadManager / 换道接管 / 自写流式）现在
 * 共用这一个判定 —— 只要它还认「慢」，三条路就都会换道，不必各自模拟一遍。
 */
public class SlowSim {

    static final long KB = 1024;

    static Method m;
    static long MIN, KEEP, GRACE;
    static int STRIKES;

    public static void main(String[] a) throws Exception {
        File dir = new File(a[0]);
        URLClassLoader cl = new URLClassLoader(new URL[]{dir.toURI().toURL()},
                SlowSim.class.getClassLoader());
        Class<?> c = cl.loadClass("com.githublite.app.JsBridge");
        m = c.getDeclaredMethod("slowToSwitch", long.class, long.class, int.class,
                long.class, long.class, long.class, long.class);
        m.setAccessible(true);
        MIN = get(c, "MIN_SPEED_BPS");
        KEEP = get(c, "KEEP_GOING_SPEED_BPS");
        GRACE = get(c, "GRACE_MS");
        STRIKES = (int) get(c, "SLOW_STRIKES");

        System.out.println("常量：MIN_SPEED_BPS=" + MIN / KB + "KB/s  KEEP_GOING=" + KEEP / KB
                + "KB/s  GRACE_MS=" + GRACE + "  SLOW_STRIKES=" + STRIKES);
        System.out.println();

        long T0 = 1_000_000L;              /* 首字节时刻 */
        long TOTAL = 50L * 1024 * 1024;    /* 50MB */

        /* 1) 好通道：1MB/s，怎么算都不该换 */
        check("好通道 1024KB/s", false, T0 + 10_000, T0, 9, 5L * 1024 * 1024,
                TOTAL, -1, 1024 * KB);
        /* 2) 慢通道：30KB/s，第 1、2 拍还不换 */
        check("慢 30KB/s 第1拍", false, T0 + 2_000, T0, 1, 60 * KB, TOTAL, -1, 30 * KB);
        check("慢 30KB/s 第2拍", false, T0 + 3_000, T0, 2, 90 * KB, TOTAL, -1, 30 * KB);
        /* 3) 第 3 拍且已过宽限期 —— 这就是「该自动换道」的那一刻 */
        check("慢 30KB/s 第3拍（过了宽限）", true, T0 + 7_000, T0, 3,
                200 * KB, TOTAL, -1, 30 * KB);
        /* 4) 同条件但在宽限期内：不换（刚起速） */
        check("慢 30KB/s 第3拍（还在宽限）", false, T0 + 2_500, T0, 3,
                100 * KB, TOTAL, -1, 30 * KB);
        /* 5) 还没出首字节：建连期不算慢 */
        check("还没出首字节", false, T0 + 20_000, 0, 9, 0, TOTAL, -1, 0);
        /* 6) 进度保护：已过 50% 且速度还有 150KB/s → 继续等 */
        check("60% 且 150KB/s（保护）", false, T0 + 9_000, T0, 4,
                30L * 1024 * 1024, TOTAL, -1, 150 * KB);
        /* 7) 过半但速度掉到 80KB/s（低于保护线的一半）→ 换 */
        check("60% 但只有 80KB/s", true, T0 + 9_000, T0, 4,
                30L * 1024 * 1024, TOTAL, -1, 80 * KB);
        /* 8) 过半且慢，但总长不知道：不做保护 → 换 */
        check("过半、总长未知、30KB/s", true, T0 + 9_000, T0, 4,
                5L * 1024 * 1024, -1, -1, 30 * KB);
        /* 9) 恰好在阈值上：不换 */
        check("正好 " + MIN / KB + "KB/s", false, T0 + 9_000, T0, 5,
                5L * 1024 * 1024, TOTAL, -1, MIN);
        /* 10) 兜底总长（expectedBytes）也要能算百分比 */
        check("用 expectedBytes 算进度（保护）", false, T0 + 9_000, T0, 4,
                30L * 1024 * 1024, -1, TOTAL, 150 * KB);

        System.out.println();
        System.out.println("结果：" + pass + " 通过 / " + fail + " 失败");
        if (fail > 0) System.exit(1);
    }

    static long get(Class<?> c, String name) throws Exception {
        java.lang.reflect.Field f = c.getDeclaredField(name);
        f.setAccessible(true);
        return f.getLong(null);
    }

    static int pass = 0, fail = 0;

    static void check(String what, boolean expect, long now, long firstDataAt, int strikes,
                      long done, long total, long expected, long speed) throws Exception {
        boolean got = (Boolean) m.invoke(null, now, firstDataAt, strikes, done, total, expected, speed);
        boolean ok = got == expect;
        if (ok) pass++; else fail++;
        System.out.println((ok ? "  ok   " : "  FAIL ") + what + "  → " + got
                + "（期望 " + expect + "）");
    }
}
