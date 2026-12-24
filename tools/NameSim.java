import java.lang.reflect.Method;

/**
 * 通道显示名的单测：下载列表那一行必须是「哪条通道」，不能是域名。
 *
 * 跑真代码：反射调 com.githublite.app.DownloadChannels.channelName()，
 * 不抄一份逻辑 —— 抄的那份改了代码也不会变。
 */
public class NameSim {
    static Class<?> DC;
    static Method NAME, SETLIST, LIST;
    static java.lang.reflect.Constructor<?> CH_CTOR;

    public static void main(String[] a) throws Exception {
        String cls = a.length > 0 ? a[0] : "build/cls";
        java.net.URLClassLoader cl = new java.net.URLClassLoader(
                new java.net.URL[]{ new java.io.File(cls).toURI().toURL() },
                NameSim.class.getClassLoader());
        DC = cl.loadClass("com.githublite.app.DownloadChannels");
        NAME = DC.getDeclaredMethod("channelName", String.class); NAME.setAccessible(true);
        SETLIST = DC.getDeclaredMethod("setList", java.util.List.class); SETLIST.setAccessible(true);
        LIST = DC.getDeclaredMethod("list"); LIST.setAccessible(true);
        Class<?> chCls = cl.loadClass("com.githublite.app.DownloadChannels$Ch");
        CH_CTOR = chCls.getDeclaredConstructor(String.class, String.class, String.class,
                boolean.class, boolean.class);
        CH_CTOR.setAccessible(true);

        int fail = 0;
        fail += eq("内置通道取名字", "加速4",
                name("https://gh-proxy.at9.net/https://github.com/o/r/releases/download/v1/x.apk"));
        fail += eq("直连", "直连", name("https://github.com/o/r/releases/download/v1/x.apk"));
        fail += eq("未知前缀不甩地址", "直连", name("https://example.org/file.apk"));

        java.util.List<Object> l = new java.util.ArrayList<>();
        l.add(make("cloud", "云析通道", "https://cdn.gh-proxy.org/"));
        l.add(make("c1", "", "https://my.proxy.example/"));
        SETLIST.invoke(null, l);
        fail += eq("空名字退中性名，不是域名", "自建通道",
                name("https://my.proxy.example/https://github.com/o/r/releases/download/v1/x.apk"));
        /* 名字里带空格的中文名照原样返回 */
        l.set(1, make("c1", "自建通道 1", "https://my.proxy.example/"));
        SETLIST.invoke(null, l);
        fail += eq("自建通道序号名", "自建通道 1",
                name("https://my.proxy.example/https://github.com/o/r/releases/download/v1/x.apk"));

        System.out.println(fail == 0 ? "\n结果：" + 5 + " 通过 / 0 失败"
                                    : "\n结果：" + (5 - fail) + " 通过 / " + fail + " 失败");
        if (fail != 0) System.exit(1);
    }

    static Object make(String id, String label, String prefix) throws Exception {
        return CH_CTOR.newInstance(id, label, prefix, false, true);
    }

    static String name(String url) throws Exception { return (String) NAME.invoke(null, url); }

    static int eq(String what, String want, String got) {
        boolean ok = want.equals(got);
        System.out.println((ok ? "  ✓ " : "  ✗ ") + what + " → " + got + (ok ? "" : "（期望 " + want + "）"));
        return ok ? 0 : 1;
    }
}
