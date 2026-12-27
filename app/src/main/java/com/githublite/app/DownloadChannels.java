package com.githublite.app;

import java.util.ArrayList;
import java.util.List;

/**
 * 下载地址的候选通道：**直连 + 若干加速镜像**。
 *
 * 为什么需要：系统 DownloadManager 是自己直连 GitHub 的。Release 附件、源码包
 * 最终都会 302 到 objects.githubusercontent.com，这个域名在国内不少宽带
 * （广电 / 移动 / 长城…）下又慢又容易中途断，表现就是「几十 KB/s 慢慢爬」或者
 * 干脆「下载失败」。而 App 里的列表、README、图片是通的 —— 它们走的是原生
 * 网络栈 + 加速镜像。所以给下载也补上同样的多通道。
 *
 * 这里只放**纯逻辑**（不碰任何 Android API），这样能直接在 JVM 上跑单元测试，
 * 不用 Robolectric。真正发起下载的是 JsBridge。
 */
final class DownloadChannels {

    private DownloadChannels() { }

    /** 「直连」这条通道的稳定标识 */
    static final String DIRECT = "direct";

    /**
     * 可用的加速镜像前缀（拼法：前缀 + 完整原 URL）。
     *
     * 扩容经过：3 条 → 5 条 → 现在 10 条。
     * 每次扩容的原因都一样：用户反馈「加速 1 2 3 全试完了还是失败」。
     * 加速镜像是第三方免费服务，**单条随时可能限速、挂掉、或回一个错误页**，
     * 所以真正有用的不是「有几个名字」，而是「有几条**拿得到文件本体**的独立的路」。
     *
     * 2026-09-21 实测（逐个用真实 Release 附件验证，取前 64KB 与本地原文件
     * **逐字节比对**，只有拿到的一字不差才算通过 —— 只看「域名能打开」会被
     * HTML 目录页和错误页骗过去）：
     *
     * | 镜像 | 内容 | 备注 |
     * |---|---|---|
     * | ghproxy.imciel.com | 一致 | 老成员，稳定且快 |
     * | gh.xxooo.cf        | 一致 | 老成员 |
     * | gh-proxy.com       | 一致 | 老成员，速度波动大 |
     * | ghfast.top         | 一致 | 老成员 |
     * | ghproxy.net        | 一致 | 老成员，偏慢，排第五 |
     * | github.boki.moe    | 一致 | 新增 |
     * | gh.idayer.com      | 一致 | 新增 |
     * | gh.ddlc.top        | 一致 | 新增；早期测过一次拿到的是目录页，本次复测通过 |
     * | ghfile.geekertao.top | 一致 | 新增 |
     * | gh.noki.icu        | 一致 | 新增，偏慢，排在最后一档 |
     *
     * 顺序大体按速度排。**别按「谁最知名」排** —— 老牌的那几个恰好不是最快的。
     *
     * 诚实的边界：这套顺序是在**当前测速环境**里跑出来的（每条取一次 64KB，
     * 环境本身的出口带宽有限，绝对速度仅供参考），更要紧的是可用性和内容正确性。
     * 真机上谁快谁慢会随运营商和时间变，所以别把顺序当成金科玉律 ——
     * 换道机制本来就是为了「排错了也能自己救回来」。
     *
     * 已排除（2026-09-21 实测，别再往回加）：
     *   gh-proxy.net / gitproxy.click
     *     —— 回的是 195~547 字节的 HTML 页面，拿不到文件；
     *   gh-proxy.monkeydev.icu / gh.jasonz.top / gh.2t.my / gh.psme.top /
     *   gh.noki.work / gh-proxy.linioi.cc / gh.sb0.top / ghfile.top /
     *   gh.lllzy.top / gh.gitmirror.top / ghproxy.click / raw.kgithub.com /
     *   gh.wuliya.xin / gh.fso.ink / gh.akass.top / gh-proxy.work / gh.d8.moe /
     *   hub.gitmirror.com / github.moeyy.xyz / gh.lliu.cc
     *     —— DNS 解析不了，或解析得到但握手超时（多数是服务已关停）；
     *   gh.h233.eu.org / github.moeyy.xyz / gh-proxy.ygxz.in / gh.1122.eu.org
     *     —— 解析得到但连不上；
     *   gh.lliu.cc      —— 回 502 的错误页（24KB HTML）；
     *   git.yylx.wiki   —— 回 404；
     *   ghproxy.homeboyc.cn / gh.con.sh —— 回 403 或一段几十字节的错误体；
     *   ghproxy.1888866.xyz —— 回 522（源站不可用）；
     *   ghps.cc / cdn.gh-proxy.com（历史记录）
     *     —— 后者下到 208KB 就断（774KB 的文件），是「下完却装不上」的典型来源。
     *
     * 维护提示：这些都是第三方免费服务，随时可能关停。加新镜像时**必须真的
     * 下载一个 Release 附件验证**（不能只看域名能不能打开），并且确认拿到的是
     * 文件本身。顺序也要按当时的实测速度重排。
     */
    /*
      ═══════ 加速通道清单（CI 实测后重排） ═══════

      验证方式：tools/probe-channels.py + .github/workflows/probe-channels.yml
      在 GitHub Actions 里跑，runner 是真实公网出口（打包环境有白名单策略，
      所有外部域名一律 403，在那里测的结果无效）。
      结果归档在 ci/channel-probe.{txt,json}。

      ── 第一组：CI 实测可用（8 条）──
      判据：状态码 200/206 + 真读到字节 + Content-Type 是 APK 而非 HTML。
      按实测速度从快到慢排，起步优先走前面的。

      ── 第二组：CI 测不出来，但**不应删除**的（8 条）──

      ⚠️ 这是本轮最需要说明的判断。

      它们在 CI 里报的是 429（Too Many Requests）/ 403 / 超时，看起来
      像「不可用」。但 GitHub Actions 的 runner 在**美国机房**，而这些
      是面向中国用户的加速镜像 —— 对海外 IP 限流或直接封禁非常常见。

      也就是说：CI 收到 429/403 **不等于国内用户用不了**。如果照着这份
      结果把它们删掉，很可能恰恰删掉了国内最好用的几条。

      所以按失败原因分类处理：
        · DNS 解析失败 → 域名真没了，全球都解析不了 → **删**
        · 返回 HTML    → 已不是文件代理            → **删**
        · SSL 证书失败 → App 里也会校验失败        → **删**
        · 429 / 403 / 超时 → 服务还活着，只是拒绝了 CI 的海外 IP
                           → **保留**，标「待观察」

      保留的这些在界面上会标「候选」，用户点一下测速就知道自己那边能不能用。

      ── 已删除（8 条，附实测失败原因）──
        gh.xxooo.cf           DNS 不存在
        mirror.ghproxy.com    DNS 不存在
        ghproxy.cfd           DNS 不存在
        gh.jiasu.in           DNS 不存在
        gh.xmly.dev           DNS 不存在
        hub.gitmirror.com     DNS 不存在
        mirror.houlang.cloud  返回 HTML 页面，不是文件
        dgithub.xyz           SSL 证书校验失败
    */
    /**
     * 出厂内置的下载通道：**一条都没有**。
     *
     * ═══ 为什么清空 ═══
     *
     * 这里先后放过 18 条、后来砍到 2 条第三方免费代理（云析通道、加速 4）。
     * 它们的共同问题是「不归我们管」：哪天限速、挂掉、回一个 HTML 错误页，
     * 用户看到的就是下载变慢或失败，而这几条也不该替用户做「把流量交给谁」的决定。
     *
     * 所以内置清空，默认直连 GitHub：
     *   · `candidates()` 的直连永远排在第一位，空清单就是「只走直连」，功能一条没少；
     *   · 需要镜像的人仍可在「下载通道管理 → 新增通道」里自己加（前缀 + 原地址），
     *     加完立刻参与候选链、测速与换道。
     *
     * ═══ 老存档怎么办 ═══
     *
     * 旧版存过的 builtin=1 条目，在 `JsBridge.ensureChannelsLoaded()` 里按这张
     * 出厂清单校验（`builtinLabelOf` 返回 null 即丢弃），升级后自动消失，
     * 不需要用户手删；用户自己加的那几条不受影响（builtin=0，跳过校验）。
     *
     * 每项：{ 显示名, 前缀, 是否实测可用（"1" / "0"） }
     */
    static final String[][] BUILTINS = {};

    /* VERIFIED_COUNT 已随清单精简去掉：现在「是否实测可用」写进 BUILTINS 第三列，
       不再是「前 N 条就是可用的」—— 精简后剩下的条目未必连续。 */

    /* ============================================================
     * 运行期可管理的通道清单
     *
     * 原来通道清单是编译期常量数组：想删一条挂掉的镜像、换一条自己搭的
     * 反代，只能改代码重新打包。这里把它变成一份**可持久化的清单**，
     * 由 JsBridge 负责读写（它才有 Context），DownloadChannels 本身仍然
     * 是纯 Java —— 方便继续在 JVM 上跑单测。
     *
     * id 是稳定标识：内置通道的 id 就是它的前缀（历史存档里存的就是前缀，
     * 不用迁移），新增的通道给一个 "c<时间戳>"。所有地方（记住的选择、
     * 测速结果、下载进度上的通道名）都认 id，不认下标 —— 删掉一条不会
     * 让别人的选择串位。
     * ============================================================ */

    /** 一条通道 */
    static final class Ch {
        final String id;
        final String label;
        final String prefix;
        final boolean builtin;
        final boolean verified;

        Ch(String id, String label, String prefix, boolean builtin, boolean verified) {
            this.id = id;
            this.label = label;
            this.prefix = prefix;
            this.builtin = builtin;
            this.verified = verified;
        }
    }

    /** 当前生效的清单；进程内只换引用，不改内容（换的时候整份替换） */
    private static volatile java.util.List<Ch> LIST = defaultList();

    /** 编译期内置的那一套，作为「恢复默认」的底稿 */
    static java.util.List<Ch> defaultList() {
        java.util.List<Ch> l = new ArrayList<>();
        for (String[] b : BUILTINS) {
            l.add(new Ch(b[1], b[0], b[1], true, "1".equals(b[2])));
        }
        return l;
    }

    static java.util.List<Ch> list() {
        java.util.List<Ch> l = LIST;
        return l == null ? defaultList() : l;
    }

    /** 整份替换。空清单没有意义（至少得留直连），退回默认 */
    /**
     * 换掉当前清单。
     *
     * null / 空 都落到出厂清单 —— 出厂清单现在是**空**的（见 {@link #BUILTINS}），
     * 所以「删光」得到的就是「只走直连」，与出厂状态一致。
     */
    static synchronized void setList(java.util.List<Ch> l) {
        LIST = (l == null || l.isEmpty()) ? defaultList() : l;
    }

    static Ch byId(String id) {
        if (id == null) return null;
        for (Ch c : list()) if (id.equals(c.id)) return c;
        return null;
    }

    /** 这个地址是拼自哪条通道（取最长前缀，避免 /gh/ 和 /gh/x/ 这种套娃误判） */
    static Ch forUrl(String url) {
        if (url == null || url.isEmpty()) return null;
        Ch best = null;
        for (Ch c : list()) {
            if (c.prefix == null || c.prefix.isEmpty()) continue;
            if (!url.startsWith(c.prefix)) continue;
            if (best == null || c.prefix.length() > best.prefix.length()) best = c;
        }
        return best;
    }

    /** 新增通道用的 id */
    static String newId() {
        return "c" + System.currentTimeMillis();
    }

    /**
     * 规范化用户填的前缀。
     *
     * 只做「明显是同一个东西的不同写法」这一层：补协议、补结尾斜杠、去空格。
     * 别的（比如把 github.com 换掉）一律不猜 —— 猜错了就是拼出 404，
     * 比让用户自己改一次难受得多。
     */
    static String normalizePrefix(String raw) {
        if (raw == null) return "";
        String p = raw.trim();
        /* 复制粘贴常带的零宽字符和成对引号：不清掉，前缀永远匹配不上任何请求 */
        p = p.replace("\u200b", "").replace("\ufeff", "");
        if (p.length() > 1 && ((p.startsWith("\"") && p.endsWith("\""))
                || (p.startsWith("'") && p.endsWith("'")))) {
            p = p.substring(1, p.length() - 1).trim();
        }
        if (p.isEmpty()) return "";
        if (!p.startsWith("http://") && !p.startsWith("https://")) p = "https://" + p;
        /*
          有人会把「前缀 + 原始地址」整段贴进来：https://cdn.gh-proxy.org/https://

          以前下面那个循环会把末尾的斜杠全吃掉，得到 .../https: 再加一个斜杠，
          存下来就是 https://cdn.gh-proxy.org/https:/ —— 拼出来的地址必然 404，
          用户看到的就是「这条通道加了也用不了」。末尾这段协议头本来就是多余的，
          这里先整段摘掉（前缀本身以斜杠结尾，拼原地址时才不会缺分隔符）。
        */
        String low = p.toLowerCase(java.util.Locale.US);
        for (String tail : new String[]{"/https://", "/http://"}) {
            if (low.endsWith(tail)) {
                p = p.substring(0, p.length() - tail.length());
                low = p.toLowerCase(java.util.Locale.US);
            }
        }
        while (p.endsWith("/") && p.length() > "https://".length() + 1) p = p.substring(0, p.length() - 1);
        if (!p.endsWith("/")) p = p + "/";
        return p;
    }

    /** 前缀是否可用：必须 http(s)、必须有主机名、不能带空格 */
    static boolean validPrefix(String prefix) {
        if (prefix == null || prefix.isEmpty()) return false;
        if (!prefix.startsWith("http://") && !prefix.startsWith("https://")) return false;
        if (prefix.indexOf(' ') >= 0) return false;
        String h = hostOf(prefix);
        return h != null && !h.isEmpty() && h.indexOf('.') > 0;
    }

    /** 只有这些域名的下载地址才允许走加速镜像（别把无关链接也送去代理） */
    static final String[] MIRRORABLE_HOSTS = {
            "github.com", "objects.githubusercontent.com",
            "raw.githubusercontent.com", "codeload.github.com",
    };

    /** 从 URL 里抠出主机名。不走 Uri.parse —— 那样就没法脱离 Android 单测了 */
    static String hostOf(String url) {
        if (url == null) return null;
        int scheme = url.indexOf("://");
        String rest = scheme < 0 ? url : url.substring(scheme + 3);
        int end = rest.length();
        for (int i = 0; i < rest.length(); i++) {
            char c = rest.charAt(i);
            if (c == '/' || c == '?' || c == '#') { end = i; break; }
        }
        String hostPort = rest.substring(0, end);
        int at = hostPort.lastIndexOf('@');
        if (at >= 0) hostPort = hostPort.substring(at + 1);
        int colon = hostPort.lastIndexOf(':');
        if (colon >= 0) hostPort = hostPort.substring(0, colon);
        return hostPort.isEmpty() ? null : hostPort.toLowerCase();
    }

    /** 这个地址能不能走加速镜像 */
    static boolean isMirrorable(String url) {
        String h = hostOf(url);
        if (h == null) return false;
        for (String m : MIRRORABLE_HOSTS) {
            if (h.equals(m) || h.endsWith("." + m)) return true;
        }
        return false;
    }

    /**
     * 请求里带了令牌。
     *
     * 注意语义在 2026-09-21 变过一次 —— 这里要写清楚，否则很容易被改回去。
     *
     * 旧做法：**带令牌就整条禁用镜像**（allowMirror = !hasAuthHeader）。
     * 当时的顾虑是对的 —— 把用户的私有仓库令牌发给第三方代理等于把账号交出去。
     * 但它带来一个很难查的副作用：前端下载 Release 附件时是无条件带认证头的
     * （`Native.authHeaders()` 只要登录了就返回 Authorization），于是**只要用户
     * 登录过，每一次下载都只剩直连一条路** —— 表现就是「开始下载 xxx（直连）」，
     * 加速、自动换道全线失效，谁也说不清为什么。
     *
     * 新做法：**照样走镜像，但走镜像时不转发凭据**（见 JsBridge.buildRequest
     * 里的 stripCredentials 判断），令牌只留给排在最后的那条直连。
     *
     *   · 公共资源的附件：镜像匿名就能取到 → 走加速，快；
     *   · 私有仓库的附件：镜像匿名取不到（GitHub 回 404）→ 立刻失败换道，
     *     最后落到带令牌的直连，照样能下载；
     *   · 令牌从头到尾没有离开本机，不存在「交给第三方代理」这件事。
     *
     * 唯一对外暴露的是 URL 本身。Release 附件的 `browser_download_url`
     * 形如 `github.com/owner/repo/releases/download/tag/xxx.apk`，里面没有
     * 凭据也没有签名，且无令牌时拿不到私有内容 —— 泄露面可以忽略。
     * 真正带签名的是 Actions 产物的 `archive_download_url`，它的域名是
     * api.github.com，本来就不在 MIRRORABLE_HOSTS 里，永远只会直连。
     */
    static boolean hasAuthHeader(String headersJson) {
        if (headersJson == null || headersJson.isEmpty()) return false;
        String s = headersJson.toLowerCase();
        return s.contains("authorization") || s.contains("bearer ") || s.contains("\"token\"");
    }

    /** 这条 URL 走的是哪条通道（稳定标识，用于记住「上次哪条通的」） */
    static String channelKey(String url) {
        Ch c = forUrl(url);
        return c == null ? DIRECT : c.id;
    }

    /**
     * 这个前缀还在不在出厂清单里；在就返回它的显示名，不在返回 null。
     *
     * 存档恢复时用它判定「这条内置通道是不是已被新版下架」
     * （见 JsBridge.ensureChannelsLoaded），用户自建的通道不受影响。
     *
     * 出厂清单现在为空（见 {@link #BUILTINS}），所以这里对任何 builtin 条目都
     * 返回 null —— 老存档里那两条第三方镜像升级后自动消失，正是想要的结果。
     */
    static String builtinLabelOf(String prefix) {
        if (prefix == null || prefix.isEmpty()) return null;
        for (String[] b : BUILTINS) if (b[1].equalsIgnoreCase(prefix)) return b[0];
        return null;
    }

    /**
     * 给进度条看的通道名，如「云析通道」/「加速4」/「自建通道 1」/「直连」。
     *
     * <p>只返回名字，**永远不返回前缀地址** —— 下载列表那一行用户的预期是
     * 「这是哪条通道」，不是「这是哪个域名」。存档里万一还留着空名字，
     * 退一个中性名字也比甩一串 URL 强。
     */
    static String channelName(String url) {
        Ch c = forUrl(url);
        if (c != null) {
            String label = c.label == null ? "" : c.label.trim();
            return label.isEmpty() ? "自建通道" : label;
        }
        /*
          直连也要说清楚是「哪条直连」。

          仓库文件现在有三条来历不同的路：官方 contents 接口、raw 域名、
          用户的加速镜像。三条里前两条都算「直连」，全叫「直连」的话，
          下载列表里点「更换通道」前后看到的是同一个名字，用户根本不知道
          它到底换了没有 —— 这次「没加载通道」的反馈就有一部分来自这里。
         */
        String h = hostOf(url);
        if (h != null) {
            if ("api.github.com".equals(h)) return "官方接口";
            if ("raw.githubusercontent.com".equals(h)) return "raw 直连";
        }
        return "直连";
    }

    /**
     * 生成候选下载地址：**官方直连打头，加速镜像兜底**。
     *
     * <p>顺序是固定的，不再有「通道策略」三档（镜像优先 / 官方优先 / 只走官方）。
     * 那三档的区别只有「谁排前面」：排在后面不等于不走 —— 慢了照样换道，
     * 所以真正被省掉的只有「先试直连」这一跳，却要用户先理解一套排序概念。
     * 国内外的网络差别交给换道去处理更实在：直连 6 秒连不上、或出过数据后
     * 连续 3 拍低于慢阈值，就换到镜像；镜像再慢，换下一条镜像。
     *
     * @param url         原始下载地址
     * @param allowMirror 是否允许走镜像（带令牌时必须传 false）
     */
    static List<String> candidates(String url, boolean allowMirror) {
        List<String> out = new ArrayList<>();
        /* 直连永远在第一位：能通就是最短的一条路 */
        out.add(url);
        if (!allowMirror || !isMirrorable(url)) return out;
        /*
          镜像按清单顺序跟在后面，不按「上次哪条通」重排。

          那套记忆已经被移除：它会让历史上某一次偶然的成功永久改写每一次
          下载的起步顺序 —— 用户看到的就是「一上来就是加速 3」，而那条通道
          此刻未必还快。固定顺序的行为可预期：慢了就走 switchChannel 换道。
        */
        for (Ch c : list()) {
            /* 只有「前缀 + 原地址」一种拼法：模板型通道（jsdelivr）已删 */
            if (c.prefix != null && !c.prefix.isEmpty()) out.add(c.prefix + url);
        }
        return out;
    }
}
