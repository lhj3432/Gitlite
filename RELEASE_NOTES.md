# GitLite v1.3.34（子页顶部那片白：元素藏在 display:none 里时就被打上了「已处理」）

> 逐元素上色的标记是「这个元素处理过了」。而折叠的页头、收起的面板、站内路由切换出来的
> 新区块，第一次扫到时全是 `display:none` —— 抓不到颜色、也没改，却照样被打上了标记。
> 等它真显示出来，就再也没人看它一眼，那块永远是原色。版本 1.3.34 / 1003034。

## 一、打标打早了

| 时刻 | 元素状态 | 1.3.33 及以前 | 1.3.34 |
| --- | --- | --- | --- |
| 首次扫描 | `display:none`（折叠页头 / 未展开的面板 / 未进入的路由） | 读到 `transparent` → 没改 → **打上 `data-gl-fit`** | 不处理、**不打标**，也不占这一趟的元素预算 |
| 800ms 后 | `display:block` 展开，自己那条浅色渐变露出来 | 已被标记 → 永远跳过 → **顶部一片白** | 观察器盯 `class` / `style` / `hidden` / `open`，变化即触发补扫 → 变深 |
| 之后每趟全量扫 | — | 这些元素一直占着预算（一页几十上百个隐藏菜单），真正该处理的被挤到预算外 | 只数真正渲染出来的元素 |

实测（折叠页头，800ms 后展开，渐变 `#fafafe → #f7f7fb → #eeeefc`）：

| 时刻 | 结果 |
| --- | --- |
| 400ms（还没展开） | `display:none`，未打标 |
| 1300ms（展开后 500ms 内） | `linear-gradient(105deg, rgb(22,27,34), rgb(22,27,34), rgb(22,27,34))`，已打标 |

顺带一个副作用修好了：zm94.com/lite 桌面渲染的浅色块 800ms 从 9 块降到 **3 块**
（只剩图片占位底色），因为预算不再被隐藏元素吃掉。

## 二、补色从「三趟定时」改成「事件驱动」

站内路由（`#/w/…`）、点开的弹层、无限滚出来的卡片，都是**用户后来才让它出现**的，
原来只在 0.6 / 1.5 / 3.5 秒各量一遍屏幕，之后出现的东西没人管。现在
`probeSoon()` 挂在这些事件上：DOM 变化、`hashchange`、`popstate`、点击、滚动停下；
限频 400ms、整页最多 80 趟，不会把主线程占住。

## 三、深色下的「字太暗」阈值 0.20 → 0.30

`#333` 的亮度正好是 0.2000，用 `< 0.20` 判会整片漏掉 —— `/w/` 详情页的正文就是这样
「深灰字压深底」，读不出来。放到 0.30 之后，该页正文恢复成 `#E6EDF3` 一档。

## 四、验证

| 项 | 结果 |
| --- | --- |
| 折叠页头 800ms 展开 | 展开后 500ms 内变深（见上表） |
| `/w/<id>` 详情页 | 正文可读；`A.btn-share` 之类浅色胶囊 `rgb(238,238,252)` → `rgb(22,27,34)` |
| 流式插入 6 张白底卡片 | 0/6 白帧 |
| 浮窗过滤样例 | 命中 5/5，`nav` 底栏 / 回顶钮 / 遮罩不动 |
| zm94.com/lite（桌面 UA） | 浅色块 3 块（全是 `img.row-thumb` 占位底）；隐藏 57 个广告位 |
| python.org / example.com | 放行 1126ms / 2086ms，过滤 0 误伤 |

**如果还有白**：这台机器没有真机通道，你截图里那个子页我没法在设备上打开。
把那个子页的**地址**（或再截一张）发我，我按它量。

# GitLite v1.3.33（读不出的颜色才是那块白：新色彩写法 + 按屏幕实测补最后一块）

> 上一版按「渐变当底色」改了 `.hero`，但真机上那条白带还在。这一版找到了两个真漏点：
> 新版 WebView 的计算样式会把 `color-mix()` 留成 `color(srgb … / …)`、把 `oklch()`
> 原样留着 —— 老的颜色正则只认 `rgb()`，读不到就当成「这一块没有底色」直接跳过。
> 另一个漏点是浅色根本不是元素画的，而是它的 `::before` / `::after` 画的。
> 版本 1.3.33 / 1003033。

## 一、颜色读不出来 = 这块永不处理

| 写法 | 计算样式实际长什么样 | 老 `parse()` |
| --- | --- | --- |
| `color-mix(in srgb, #fafafe 88%, transparent)` | `color(srgb 0.980392 0.980392 0.996078 / 0.88)` | 读成 `null` → 当「没底色」跳过 |
| `oklch(0.98 0.01 275)` | `oklch(0.98 0.01 275)`（原样保留） | 同上 |

现在 `parse()` 认：`#rgb` / `#rrggbb` / `#rrggbbaa`、`rgb()`（逗号与空格两种、带 `/ alpha`）、
`hsl()`、`oklch()`、`oklab()`、`color(srgb …)`（`srgb-linear` 与 p3 也走同一条，只用来判明暗，够用），
具名色交给一个 1×1 canvas 归一化后再读。`oklch → oklab → 线性 sRGB → sRGB` 用标准矩阵自己算，
不依赖 WebView 版本。

`mapGradient()` 也重写了：不再用正则在整条渐变里找 `rgb(...)`，而是**按顶层逗号切段、逐段取首 token**
（括号里的逗号不算），所以 `color(srgb …)`、`oklch(…)`、`to right`、`105deg` 混在一条渐变里也能逐个换色标，
方向、断点、透明色标、alpha 全部原样保留。

## 二、新增「量一遍再补」：`probeFix()`

逐元素上色只能处理「读得出颜色的元素」。剩下三类漏点它永远碰不到：颜色读不出、
渐变里一个色标都读不出、浅色由伪元素画。所以再补一层反向的检查：

在视口上打 **8 × 14 网格**，每点 `elementFromPoint` 取到元素，然后从它往祖先走，
取**第一层真正上色的**（自己的背景色 → 自己的渐变第一色标 → `::before` → `::after`），
拼出「这一块屏幕实际是什么颜色」。与主题反档（深色主题下 lum > 0.62、浅色主题下 < 0.18）就地把那一层改掉：

| 谁在画 | 怎么改 |
| --- | --- |
| 元素自己的背景色 | 换成主题档位 |
| 元素自己的渐变 | `mapGradient()` 逐色标换；一个都读不出就整条压平并垫主题底色 |
| `::before` / `::after` | 给元素打 `data-gl-ps="k"`，生成 `[data-gl-ps="k"]::before{background:…!important;background-image:none!important}` |
| `body`（有背景图时） | 保持半透明底板 `rgba(13,17,23,.92)`，别把壁纸拍死 |
| `<img>` / `<canvas>` | 不碰（那是页面内容） |

时机：`__glReveal()` 放行之后、**同一个任务里**跑，所以补出来的颜色跟着这一帧画出来，不会再白一下；
0.6 / 1.5 / 3.5 秒的三趟补扫也各跑一次。

## 三、验证

**新样例页**（一条渐变同时用 `oklch()` 与 `color-mix()`，另有一块白只由 `::before` 画）

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 渐变（`linear-gradient(105deg, oklch(0.98 0.005 275), color-mix(in srgb, #f7f7fb 92%, transparent), #eeeefc)`） | 原样白 | `linear-gradient(105deg, rgb(22,27,34), rgba(22,27,34,0.92), rgb(22,27,34))` |
| 白来自 `::before` 的块 | 白 | `data-gl-ps="p1"`，`::before` → `rgb(13,17,23)` |
| 浅灰卡片 | `rgb(246,248,250)` | `rgb(22,27,34)` |

**回归**（无头）

| 项 | 结果 |
| --- | --- |
| 流式插入 6 张白底卡片，插入后到下一帧的底色 | 0/6 白（`rgb(22,27,34)`） |
| 浮窗过滤样例（5 个该隐藏 + 3 个不该动） | 命中 5 / 5，`nav` 底栏、回顶钮、遮罩原样 |
| zm94.com/lite（桌面 UA） | 浅色块 800ms 9 块 → 5s 剩 3 个 `img.row-thumb` 占位底；隐藏 57 个广告位，正文 0 误伤 |
| python.org / example.com | 过滤 0 误伤；放行 1096ms / 2090ms |
| 护栏兜底（只装护栏） | 3.2 秒硬放行，`html` 透明 |

**说明**：这台机器没有真机、也没有设备调试通道，那块白没法在设备上直接复现。这一版做的是
「把读不出的颜色读出来」+「按屏幕实测把最后一块补上」，两条合起来覆盖了该站移动版顶层能画的每一种层。
如果装上还白，只需要告诉我两件事：是否设了背景图、是否只有这一站 —— 那就是第三种来源，我按这两条线索继续。

# GitLite v1.3.32（「又闪白」的真因是观察器一次都没装；广告位与浮窗开始过滤）

> 上一版就写了「新插入的节点当场换色」，代码也确实是那么写的 —— 但那行 `watch()`
> 挂在 `if (window.__glFitForced)` 底下，而 `__glFitForced` 是「第一趟真改过东西」
> 的意思。页面首屏本来就与主题同档时它一个都不会改，观察器于是从来没装上。
> 版本 1.3.32 / 1003032。

## 一、闪白的真因：门槛写错，观察器没装

| | 1.3.31 | 1.3.32 |
| --- | --- | --- |
| 装观察器的条件 | `if (window.__glFitForced) watch();` | 无条件 `watch()` |
| 首屏一个都没改的页面（同档页、纯文字页） | 没有观察器 → 后插入的节点只等 0.6s / 1.5s / 3.5s 三趟补扫 | 新节点进 DOM 即换色，跟着这一帧一起画 |
| 每 250ms 追一张白底卡片的页面，插入后到下一帧实测底色 | **6/6 白**（`rgb(246,248,250)`） | **0/6 白**（`rgb(22,27,34)`，1ms） |

为什么门槛是错的：`__glFitForced` 只说明「这一屏现在需不需要改」，不说明「以后会不会
有新内容」。而流式渲染、列表分页、骨架屏换成真数据，全都是后面才进 DOM 的。
现在改成无条件装 —— `watch()` 自己会判断 `document.body` 与 `MutationObserver` 是否存在。

## 二、新注入脚本 browser-cleanup.js：广告位、浮窗、飘图

四类判定，从硬证据到经验判断：

| # | 判据 | 命中即隐藏 |
| --- | --- | --- |
| ① | `<iframe>` 的 `src` 域名/路径属于广告网络（googlesyndication、doubleclick、amazon-adsystem、taboola、criteo、adnxs…） | 硬证据，不看布局 |
| ② | `<ins class="adsbygoogle">`，或 id/class 里整词写着 `ad-slot` / `adslot` / `ad-unit` | 站点自己标的广告位 |
| ③ | `position:fixed\|sticky`，且文字 ≤80 字并整段是推广语（下载 App / 打开 App / 扫码 / 二维码 / 广告…），或 id/class 整词写着 `float` / `popup` / `pop-ad` / `qrcode` / `app-guide` | 底部下载条、二维码浮窗、气泡 |
| ④ | `position:fixed\|sticky`、`z-index ≥ 300`、占屏 5%–45%、几乎没有文字、里面是图/画布/视频 | 右下角飘图、贴片广告 |

**明确不碰的**（宁可漏，不可误删）：`html` / `body` / `main` / `article` / `nav` / `header` /
`footer`；任何里面装着 `<main>`/`<article>` 的块；占屏超过 60% 的固定层（更可能是正文遮罩或
全屏播放器，留给用户自己关）；只有 36px 的「回到顶部」小圆钮（面积不到 5%）。

落手只有一件事：`display:none !important`，并在元素上留 `data-gl-hide="<原因>"` 便于排查。
不删节点 —— 有些框架拿节点状态做逻辑，删了会报错。站内 JS 后插的浮层由观察器接手（新增节点
即时判、`class`/`style` 变了重判一次），2.5 秒再补扫一趟懒加载出来的。

**验证**

| 场景 | 结果 |
| --- | --- |
| 样例页（下载条 + 二维码浮窗 + 飘图 + pagead iframe + `ins.adsbygoogle` + 站内底栏 + 回顶钮 + 全屏遮罩） | 命中 5 / 5，原因分别为 `promo-float` ×2、`named-float`、`ad-frame`、`ad-slot`；底栏、回顶钮、遮罩 **原样保留** |
| zm94.com/lite | 隐藏 57 个，全部是 `ins.adsense-*` 与 `.ad-slot`，正文与底栏 0 误伤 |
| python.org / example.com | 隐藏 0 个（没有误判） |

注入点两处：`onPageStarted` 的护栏里一起装（整页扫描放到下一个 tick，先让配色与放行做完，
不抢首帧），以及 `onPageFinished` 的 `injectAll`。

# GitLite v1.3.31（zm94.com/lite 顶部那块白：它是渐变，不是背景色）

> 你点的那块白不是漏扫，是它压根没有 `background-color` —— 白是
> `background-image: linear-gradient(105deg, #fafafe, #f7f7fb, #eeeefc)` 画出来的。
> 只改背景色，渐变照样盖在上面。版本 1.3.31 / 1003031。

## 一、真因：渐变也是底色

| 元素 | 实测 | 之前的结果 |
| --- | --- | --- |
| `.hero.hero-content-first`（页头） | `background-color: transparent`，`background-image: linear-gradient(105deg, rgb(250,250,254), rgb(247,247,251), rgb(238,238,252))` | 透明底 → 判为「没有底色」→ 跳过，渐变原样画在最上面 |

这种写法在白底站非常普遍（页头、卡片、按钮全都是渐变换色阶）。修法是新增
`mapGradient()`：把渐变里**中性**的色标逐个换成主题档位，方向、断点、层次都不动。

三条保护：彩色色标一律不碰（品牌绿按钮的渐变留在原色）；`alpha ≤ 0.05` 的色标跳过
（`transparent` 那头要保持透明，否则渐变会变成硬边）；半透明色标保留 alpha
（白纱压图片的情况不会被拍成实心）。`body` 自己的渐变单独处理一次 —— 它不在逐元素
遍历里（底色由基础覆盖表管）。

## 二、顺带修掉两件同源的事

**① 只扫前 3000 个元素。** 这个站有 5540 个元素，第 3000 个之后的全是原色
（`#toast`、`#botPanel` 这些正好排在 4200 名开外）。现在改成两段：先扫**屏幕附近**
的一批（首屏立刻正确，也是「放行」的判据），其余元素由后台 `drain()` 每 16ms 扫 900 个
补完，最多补 4 秒。看过的元素一律打标（改没改都打）—— 不打的话下一趟会重新算它，
预算就永远花在「本来就对」的那批上。

**② 站内 JS 后建的浮层。** 底部导航 `.tab-bar`、`#toast`、`#botPanel` 都是页面跑起来
之后才插进 DOM 的。原来只靠 MutationObserver，去抖 700ms、最多 6 趟，实测装完要两秒多
才变色。现在去抖降到 300ms、趟数提到 24，并在 0.6s / 1.5s / 3.5s 各补一趟。

## 三、验证（无头，真站 zm94.com/lite）

| 项 | 结果 |
| --- | --- |
| 页头渐变 | `rgb(22,27,34)`（原 `#fafafe` 三档渐变），文字仍浅色 |
| 全页浅色块 | 从「10 块（含页头、底栏、toast、面板）」降到 **0 块**（图片占位底色与广告 iframe 除外） |
| 底部导航 / toast / 弹出面板 | 全部 `rgb(13,17,23)`，`data-gl-fit` 已打标 |
| 首屏上色耗时 | 屏幕附近一批 ≈ 900 个元素，单趟 10–20ms，放行不等后台补扫 |
| 其余站点回归 | `python.org`、`example.com` 配色不变，品牌色保留 |

`assembleRelease` BUILD SUCCESSFUL；包内前端 34 文件 0 问题；959 213 字节；
SHA-256 `2509c393…1bc4`；`versionCode 1003031` / `1.3.31`；`sdkVersion 35` /
`targetSdk 37` / `compileSdk 37`；权限仍 8 条；签名 `d824a1d4…1dd88`，可直接覆盖安装。

边界（如实）：`<img>` 自己的占位底色不动（图一加载就被盖住，改了反而闪）；跨域 iframe
里的内容（广告位、内嵌播放器）改不到；Shadow DOM 内部同样改不到。

# GitLite v1.3.30（内置浏览器：先给你看底色，配色好了再出内容）

> 你想的那套顺序就是对的：先把壁纸 / 页面底色亮出来，页面画出来也是空的，
> 等逐元素配色跑完再一次性显示。版本 1.3.30 / 1003030。

## 一、闪白其实有两个来源

| 来源 | 之前 | 现在 |
| --- | --- | --- |
| WebView 自己那层白底（页面还没画上来） | 有壁纸时透明，没壁纸时铺主题色 —— 两套画法 | 一律透明，交给根布局（壁纸或页面底色），只剩一套 |
| **页面自己画的第一帧** | 白底站从「开始绘制」到「配色跑完」整屏是它原本的白，慢站能白上一两秒 | 画之前就把 body 藏起来，配色跑完再放行 |

第二行才是主要来源：上一版要等 `onPageFinished`（整页 load 完）才注入配色，
中间那段时间用户看到的就是全白的页面。

## 二、做法：首帧护栏

新增 `assets/web/js/browser-firstpaint.js`，原生在 **`onPageStarted`** 就注入（不是加载完）：

1. `html{background:<主题色> !important}` —— 有背景图时钉成透明，壁纸直接透上来；
2. `body{visibility:hidden !important}` —— 页面即便画了第一帧，画出来也是空的；
3. 顺带把配色脚本也提前注入，让它挂在 `DOMContentLoaded` 上就上色（不等整页 load）；
4. 上色完成后 `__glReveal()` 删掉护栏样式 —— 用户看到的第一帧已经是适配过的配色。

两级兜底，避免空屏拖太久：**1.2 秒**还没到 `DOMContentLoaded`，就先给已经解析出来的
部分上色并放行（后面到的内容由 MutationObserver 补扫）；**3 秒**还不行就硬放行，
宁可看到原色也不让用户对着空屏。

同时关掉系统的「算法深色化」（`setAlgorithmicDarkeningAllowed(false)`）：配色现在由
`browser-fit.js` 逐元素负责，两套一起开着是同一件事的两份实现 —— 系统那套在绘制阶段
整页反色，连品牌色和图片一起变，还压不住页面写死的白面。

## 三、验证（无头，模拟原生注入顺序）

| 场景 | 结果 |
| --- | --- |
| 白底站 + 阻塞脚本拖 1.5 秒（正文已解析、整页未 load） | 0–1500ms 期间 `body` 不可见、`html` 底色 `rgb(13,17,23)`；1500ms 一次性出现，卡片已是 `rgb(22,27,34)` |
| 只装护栏、不装配色 | 800ms 时仍藏着；3200ms 由兜底放行 |
| 浅色主题 + 背景图 | `html` 透明、`body` 半透明白、卡片保持浅色，正常放行（不误藏） |
| `example.com` / `python.org` 真实站点 | 放行即已上色，`html`/`body` 均为 `#0D1117`，品牌色保留 |

`assembleRelease` BUILD SUCCESSFUL；包内前端 34 文件 0 问题；957 365 字节；
SHA-256 `09ed2f47…1e81`；`versionCode 1003030` / `1.3.30`；`sdkVersion 35` /
`targetSdk 37` / `compileSdk 37`；权限仍 8 条；签名 `d824a1d4…1dd88`，可直接覆盖安装。

边界：护栏靠 JS 注入，JS 被彻底禁用的页面照旧（那种情况也不会有配色）；重定向换文档时
`onPageCommitVisible` 会再注入一次；iframe / Shadow DOM 内部仍是原色。

# GitLite v1.3.29（内置浏览器：清理改走「我的 → 清除缓存」那一条路）

> 不再给内置浏览器写单独的清理逻辑。进去过浏览器，「点击底栏累计」这一轮就直接算满，
> 下一次点底部导航栏就走既有的「清除缓存」。版本 1.3.29 / 1003029。

## 一、原来的问题：两套清理，两套账

上一版是「关掉浏览器就在 `onDestroy` 里清缓存 / 表单 / 历史」。问题有三个：

- 跟「我的 → 清除缓存」是**两份实现**，哪天改了其中一边，另一边不会跟着；
- 清了什么、什么时候清，界面上看不见，「清除缓存条件」右侧那个数也不含这一次；
- `clearCache(false)` 作用在**马上要被 destroy 的那个 WebView** 上，本来就快没了。

## 二、现在的做法

| 时机 | 动作 |
| --- | --- |
| 内置浏览器 `onCreate` | 写一个标记 `browser_visit = 1` 到 `hub_prefs`（纯字符串，原生不解析设置 JSON） |
| 下一次点底部导航栏 | 前端 `bumpTabClick` 读到标记：这一次直接按「已累计到阈值」算 → 走原有的 `clearAllData` |
| 同一次点击里 | 标记立刻消费掉（写 0），计数归零进入下一轮 |
| 「清除缓存条件」填 0 | 不清，但标记照样消费 —— 留着它，之后哪天把条件改成 30，下一次点底栏会莫名其妙立刻清 |

`WebViewActivity.onDestroy` 里那三行 `clearCache / clearFormData / clearHistory` 删掉：
真正生效的是 `App.clearAllData()` → `JsBridge.clearCacheDeep()`，它作用于主界面那个
长期活着的 WebView，同时把接口内存缓存、译文缓存、路由页面缓存一起清。
Cookie（github.com 登录态）与下载目录里的文件照旧不动。

设置页那一栏的说明补了一句「进过内置浏览器后，下一次点底栏就清一次」（英文同步），
右侧的「已点/阈值」也如实显示 —— 进过浏览器后立刻变成「阈值-1 / 阈值」，还差 1 下。

## 三、验证（无头，桩桥）

| 步骤 | 结果 |
| --- | --- |
| 阈值 5、从 0 开始点两下 | `2/5`，未触发 |
| 写入 `browser_visit=1`（模拟进过浏览器） | 右侧显示 `4/5`，「还差 1 下」 |
| 再点一下底栏 | 触发清理（原生 `clearCacheDeep` 被调用 1 次），计数归零 `0/5`，标记清空 |
| 阈值 0 时点一下 | 不清理，标记消费掉 |
| 之后把阈值改成 30 再点一下 | 只算 1 下（`1/30`），不会误清 |

`assembleRelease` BUILD SUCCESSFUL；包内前端 33 文件 0 问题；953 808 字节；
SHA-256 `292f0b76…5166`；`versionCode 1003029` / `1.3.29`；`sdkVersion 35` /
`targetSdk 37` / `compileSdk 37`；权限仍 8 条；签名 `d824a1d4…1dd88`，可直接覆盖安装。

边界：清的是缓存与页面缓存，不清登录令牌、设置、背景图、已下载文件（与「我的 → 清除缓存」
完全同一套口径）；标记只在应用内切走再点底栏时消费，若一直停在浏览器里不动，则等下次回应用。

# GitLite v1.3.28（修：网页配色真的会变了）

> 上一版说「强制跟随主题」，实际装上去看不出变化 —— 因为它只改了 `html/body` 的底色，
> 而第三方页面的白色表面都在**内层容器**上，body 的底色被整片盖住。版本 1.3.28 / 1003028。

## 一、为什么上一版白改

`body{background:#0D1117}` 只决定「什么都没画的地方」是什么颜色。`<div class="page">{background:#fff}`、
`.card{background:#f6f8fa}`、`<th>`、表格行这些东西各自刷自己的底色，把 body 盖得严严实实 ——
注入成功、样式也在，但肉眼零变化。这也解释了「以前只有 raw 文件、纯文本那种没写底色的页会变深」。

## 二、现在的做法：逐元素重上色

扫一遍 `body` 下的元素（上限 3000 个），按角色分别判断：

| 对象 | 规则 |
| --- | --- |
| 近中性底色（色度 < 0.08） | 贴主题三档：纯白 → `#0D1117`、浅灰面 → `#161B22`、深字 → `#E6EDF3`；浅色主题反向 |
| 近中性文字 | 同上，深色主题下深字变浅字 |
| 彩色底色（品牌绿按钮、蓝色 banner、黄色 Donate） | **不动** —— 那些块的文字是页面照着自己底色配好的，连底一起翻只会配出「浅蓝字压浅蓝块」 |
| 彩色文字 | 只在明显看不清时（深色主题下亮度 < 0.35）才提亮 |
| 普通链接 | 给主题链接色；**按钮样式的链接**（自带底色）不动 |
| 图片 / 视频 / canvas | 完全不碰，不做反色 |

两个容易踩的坑，这版都处理了：

- **不能拿 HSL 饱和度判中性**。`#F6F8FA` 这种冷白在 HSL 里饱和度有 0.28，会被当彩色翻成蓝灰；
  改用色度 `(max-min)/255` 判，阈值 0.08。
- **同一元素只处理一次**（打 `data-gl-fit` 标记）。否则第二趟读到的是自己刚写进去的颜色，
  会再翻一次，「越翻越偏」正是第一版的现场。

页面**本来就与主题同档**时不等于完全跳过：仍然会收拾局部出格的块（深色页里插进来的一块白卡片），
阈值放宽到「明显出格」才算（深色主题下亮度 > 0.80 的白块、< 0.20 的近黑字），
所以深绿按钮、白字标题这些合理搭配不会被翻掉。

## 三、验证

| 项 | 结果 |
| --- | --- |
| 浅页 + 深色主题 | body/page → `#0D1117`、卡片 → `#161B22`、正文 `#E6EDF3`、次要字 `#8B949E`、绿按钮与白字原样 |
| 浅页 + 浅色主题 | 0 处改动（`data-gl-fit` 计数 0），按钮白字原样 |
| 深页 + 深色主题（中间一块白卡片） | 只有那块白卡片被翻成 `#0D1117` + 浅字，其余不动 |
| 真实站点 `python.org`（810 个元素） | 16–23ms 完成，243 个元素重上色；页面整体转深，Python logo、黄色 Donate、蓝色区块原色保留 |
| `assembleRelease` | BUILD SUCCESSFUL |
| 包内前端 | 核对 33 个文件，0 个问题 |
| 包信息 | 953 372 字节；`versionCode 1003028` / `1.3.28`；`sdkVersion 35` / `targetSdk 37` / `compileSdk 37`；权限 8 条 |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可直接覆盖安装 |

仍在的边界：Shadow DOM / iframe 内部不处理；只处理首屏 3000 个元素 + 之后 6 次增量补扫，
超长无限滚动页后面部分可能仍是原色；行内 `!important` 会盖掉页面的 hover 态变色。

# GitLite v1.3.27（应用接管所有外部网页链接）

> 点一条外部链接，人就被甩进系统浏览器，回来还得重新找位置；内置浏览器里点 `target="_blank"`
> 的链接又没有反应。这版把「指向外部」的链接全部收回应用自己手里。版本 1.3.27 / 1003027。

## 一、主界面：外部网页不再交系统

`MainActivity.shouldOverrideUrlLoading` 以前把**所有** http/https 直接丢给 `openExternal`（系统浏览器）。
现在分三段：

| 链接 | 去向 |
| --- | --- |
| `http://` / `https://` | 内置浏览器 `WebViewActivity`（共享 Cookie、能下载、能整页翻译、能改地址） |
| `mailto:` / `tel:` / 其它 `xxx://` scheme | 系统（这类只能由对应的 App 接） |
| `file://`（非 SPA 入口）/ `about:` / `data:` / `blob:` | 老规矩：拦掉或放行，不变 |

主界面是 SPA，站内路由走 `pushState` 根本到不了这里；能到这里的都是真·外部地址
（`target=_blank`、第三方站点、raw 文件），所以这一改不会影响站内跳转。

## 二、前端：同一件事只有一个出口

新增 `NativeBridge.openLink(url, title)`：网页进内置浏览器，其它 scheme 交系统。
`app.js` 里 `a[target="_blank"]` 的全局委托改成调它 —— 以前那一条也是直接开系统浏览器。
`openExternal` 保留原样，只服务于「用系统浏览器打开」这类**用户显式选择**的入口
（如令牌页那颗按钮）。

## 三、内置浏览器：新窗口链接收回当前页

内置浏览器只有一个 WebView，也没实现 `onCreateWindow`：`target="_blank"` 与 `window.open()`
在那一页里等于什么都不会发生 —— 「点了没反应」最常见的来源。

新增注入脚本 `assets/web/js/browser-links.js`（与翻译、配色适配一起在 `onPageFinished` 注入）：

- 点击带 `target="_blank"` 的 http(s) 链接 → 当前页打开（冒泡阶段挂，页面自己处理过的不抢）
- `window.open(url)` → 同样当前页打开，不再指望开第二个窗口
- `mailto:` / `tg://` / `intent://` 一律不拦，交回页面自己

## 四、验证

| 项 | 结果 |
| --- | --- |
| `browser-links.js` 单测（puppeteer） | `target="_blank"` 与 `window.open` 都变成当前页导航（请求命中 `example.com/blank-target`、`/popup`），普通链接行为不变，`mailto:` 未被拦截 |
| `assembleRelease` | BUILD SUCCESSFUL |
| 包内前端 | 核对 33 个文件，0 个问题 |
| 包信息 | 950 612 字节；`versionCode 1003027` / `1.3.27`；`sdkVersion 35` / `targetSdk 37` / `compileSdk 37`；权限 8 条 |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可直接覆盖安装 |

本机无 adb 设备，`shouldOverrideUrlLoading` 与内置浏览器内的实际点击只能靠代码路径核对。

# GitLite v1.3.26（内置浏览器：地址栏可改；网页配色强制跟随主题）

> 地址栏原来是一行只能看的灰字，换域名得退出去重开；网页配色只看页面自己的脸色 ——
> 写死白底的页面在深色主题里白一块，写死黑底的页面在浅色主题里黑一块。版本 1.3.26 / 1003026。

## 一、地址栏可编辑

`TextView` 换成 `EditText`，外观不变（无边框、同字号同灰度），点一下就能改：

| 操作 | 行为 |
| --- | --- |
| 点进地址栏 | 全选当前地址，直接输入即覆盖 |
| 键盘「前往」 | 没写协议按 `https://` 补全 → 走新地址（换道链随之复位） |
| 点别处失焦 | **不导航**，还原成当前页地址（防手滑） |
| 页面加载完 | 只有地址栏没在编辑时才刷新显示 |

## 二、网页配色强制跟随主题

新增注入脚本 `assets/web/js/browser-fit.js`，页面加载完成后量一次**实际底色**：

- 与应用主题一致 → 什么都不做（不上去改别人家的设计）
- 不一致 → 追加一张覆盖表：`html/body` 底板与基础文字色、链接色、输入框，以及 `color-scheme`

关键在最后一条：光改 `body` 是压不住页面写死在元素上的 `color` 的（深色页强制浅色后就是白字白底）。
所以同时扫一遍 `body *`，给**透明底色**的元素打 `data-gl-fg` 标记，由覆盖表把文字色拉回来；
有自己底色的块（卡片、按钮、徽章）保持原配色 —— 那里面的文字本来就压在它自己的底色上，硬改反而看不见。

| 场景 | 结果 |
| --- | --- |
| 深色主题 + 写死白底的页面 | 底板 `#0D1117`、正文 `#E6EDF3`、链接 `#58A6FF` |
| 浅色主题 + 写死黑底的页面（文字色也写死） | 底板 `#FFFFFF`、正文 `#1F2328`、链接 `#0969DA` |
| 主题与页面一致（如 github.com 自己切深浅） | 不加样式、不打标记 |
| 设了背景图 | 底板换成 `rgba(13,17,23,.92)` / `rgba(255,255,255,.94)`，壁纸透得出来 |

Chromium 的算法深色化仍然保留（深色主题下对没写深色的页面做语义化压暗），
这一层只处理它管不到的那部分。

## 三、验证

| 项 | 结果 |
| --- | --- |
| 覆盖表单测（puppeteer） | 5 种组合：浅页+深主题 / 浅页+深主题+壁纸 / 浅页+浅主题 / 深页+浅主题 / 深页+深主题 —— 前两组与第四组生效，其余不加样式；底板色值与设计一致，壁纸档为 `.92` / `.94` |
| 写死颜色的极端页 | 深页+浅主题：`h1`/正文 `#1F2328`、链接 `#0969DA`、卡片保留自身 `#161B22` + 浅字（可读）；浅页+深主题：正文 `#E6EDF3`、卡片保留 `#F6F8FA` + 深字 |
| `assembleRelease` | BUILD SUCCESSFUL |
| 包内前端 | 核对 32 个文件，0 个问题 |
| 包信息 | 949 040 字节；`versionCode 1003026` / `1.3.26`；`sdkVersion 35` / `targetSdk 37` / `compileSdk 37`；权限 8 条 |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可直接覆盖安装 |

已知取舍：按元素是否「有自己底色」区分文字色，遇到半透明卡片会跟着页面原色走；
本机无 adb 设备，地址栏交互只能靠代码路径核对。

# GitLite v1.3.25（内置浏览器：背景图当页面基底、顶栏一键整页翻译）

> 设置里设过背景图，主界面铺得出来，点开内置浏览器又是纯色 —— 那页是原生画的，读不到前端的图。
> 这版把同一张图同步到原生落成文件，当页面基底；再给顶栏加一枚「译」，把整页正文交给应用自己的
> 翻译引擎（Key、顺序、接力只有一份实现）。版本 1.3.25 / 1003025。

## 一、背景图落到内置浏览器的页面基底

| 环节 | 做法 |
| --- | --- |
| 前端 | `App.applyBackground()` 拿到 data URL 后调 `App.syncBackdrop()`：`bgSync` 指纹（长度 + 末 24 字符）判重，只在换图后写一次 |
| 桥 | `NativeBridge.setBackdrop(dataUrl)` → `JsBridge` 剥 `data:image/` 前缀、Base64 解码，写 `filesDir/backdrop.jpg`（先 `.tmp` 再 rename；>6MB 丢弃；跑在网络池线程） |
| 原生 | `WebViewActivity.buildBackdrop()` 按屏宽二分之一采样解码，上面压一层主题蒙版（深色 `D90D1117`、浅色 `E6FFFFFF`），铺在 `root` 上 |
| 透出 | 有图时 `wrap` 与 WebView 两层都改 `TRANSPARENT` —— 否则 WebView 自己那块不透明底色会把壁纸挡回去 |

清背景（长按「设背景图」）时前端调 `clearBackdrop()` 删文件，下次进浏览器回到纯色。
蒙版浓度是为了正文可读：太浓看不出图，太淡黑字压不住。

## 二、顶栏「译」：整页翻译

那一页是第三方网页，装不下应用里那套翻译 UI，但「用哪个引擎、Key 在哪、失败换谁」不能写第二份。
所以分成两半：

```
页面（注入脚本）                 主界面（translate.js）
收集文本节点 ──GitLiteTr.request──► GhTranslator.browserBatch
   ▲                                    │ planPool() 顺序，逐个试
   └────── __glApply ◄─trBrowserResult──┘ 第一个长度对得上的结果
```

- **收集**：`TreeWalker` 取文本节点，跳过 `SCRIPT/STYLE/NOSCRIPT/PRE/CODE/KBD/SAMP/TEXTAREA/INPUT/SELECT/OPTION/SVG/CANVAS/IFRAME`
  与可编辑区，以及纯数字符号、URL、邮箱、SHA、文件路径；一页上限 800 段，按 40 段 / 4000 字符切批
- **落地**：只改 `nodeValue`，保留原前后空白，不动 DOM 结构 —— 链接、加粗、折叠、点击都不受影响
- **切换**：按钮「译」→ 翻；完事变「原」→ 点回原文（逐节点还原）。换页自动复位
- **失败**：30 秒没回话、引擎全不可用、或返回条数不对，这一批就保持原文，不留半句译文

## 三、验证

| 项 | 结果 |
| --- | --- |
| `assembleRelease` | BUILD SUCCESSFUL |
| 包内前端 | 核对 31 个文件，0 个问题 |
| 注入脚本单测（puppeteer） | 代码块 / textarea / script / 可编辑区未动；URL、邮箱、SHA、纯数字、路径均未送翻；前后空白保留；再点一次 `innerText` 与翻前逐字节一致；按钮状态 `off → on → off` |
| 真实页面（github.com 仓库页 412dp） | 769 个文本节点 → 19 批 / 15 615 字符；注入 2ms；标题与简介整段译出 |
| 包信息 | 944 398 字节；`versionCode 1003025` / `1.3.25`；`sdkVersion 35` / `targetSdk 37` / `compileSdk 37`；权限 8 条 |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可直接覆盖安装 |

已知取舍：按文本节点翻，一句话被行内 `<b>` / `<a>` 切开时会分成几句分别译（换来的是链接与加粗原样保留）。
本机没有 adb 设备，背景基底与按钮只能靠代码路径与注入脚本的无头实测核对。

# GitLite v1.3.24（内置浏览器：直连优先、自动换道、下载接应用下载器、关闭即清）

> 内置浏览器这一路原来是「一次性页面」：网络只有直连一条、网页里点下载没有反应、
> 关掉之后 HTTP 缓存还留着。这版把它接进应用自己的两套基础设施 —— 下载通道与下载器。
> 版本 1.3.24 / 1003024。

## 一、直连优先，失败自动轮流换道

| 场景 | 行为 |
| --- | --- |
| 主文档 | 先直连（Cookie / 网页登录态不受影响） |
| `onReceivedError`（仅主文档、排除 `ERR_ABORTED` / 不支持的 scheme） | 取 `DownloadChannels.candidates(url, true)`，按 `直连 → 各条前缀` 顺序 `loadUrl` 下一条，Toast 提示「直连不通，换到「通道名」重试」 |
| 全试完仍失败 | Toast「直连和各条通道都试过了，仍然打不开」，停在系统错误页 |
| 没配任何通道（出厂状态） | 候选链只有直连一条，行为与改动前完全一致 |

顺序与下载一致：**直连永远第一**，不记忆「上次哪条通」，避免某次偶然成功永久改写起步顺序。
只对主文档换道 —— 子资源各自有兜底，替它换道会让同一页一半直连一半代理，Cookie 也对不上。

`originUrl` 单独存：换道重载后 `currentUrl` 会变成「前缀 + 地址」，再拿它生成候选就会套娃。

## 二、网页里的下载交给应用下载器

原来 `WebViewActivity` 没有任何 `DownloadListener`，网页里点下载等于什么都没发生。
现在接到 `JsBridge.enqueueWebViewDownload(url, ua, name)` —— 通道换道、落盘（`Download/GitLite/`）、
进度通知、卡住续传都是既有那一份实现，不在浏览器里再写一套。

主界面没活着时（理论上不会）退回系统浏览器，至少不留「点了没反应」。

## 三、关闭时清理

`onDestroy` 且 `isFinishing()` 时清掉：WebView 的 HTTP 缓存、表单数据、前进后退记录。

**不动的两样**：Cookie（github.com 的登录态，主界面也共用，清了就得重新登录网页）与下载目录里
已落盘的文件（那是用户的文件，不是缓存）。转屏等重建不触发清理。

## 四、顺带：默认标题跟随界面语言

原来写死「浏览器」，界面切成英文时这一页还挂中文标题。现在读 `gh_lang`（空串 = 跟随系统，
与前端 `I18n.fromSystem()` 同一套归一规则），`en` 显示 `Browser`。

## 五、验证

| 项 | 结果 |
| --- | --- |
| `assembleRelease` | BUILD SUCCESSFUL |
| 包内前端 | 核对 30 个文件，0 个问题（本轮前端未改） |
| 权限 | 仍 8 条 |
| 包信息 | 936 966 字节；`versionCode 1003024` / `1.3.24`；`sdkVersion 35` / `targetSdk 37` / `compileSdk 37` |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可覆盖安装 |

本机没有 adb 设备，换道与下载只能在代码路径层面核对；通道换道需要先在「下载通道管理」里
加一条前缀才能真正触发（出厂清单是空的）。

# GitLite v1.3.23（内置浏览器跟随应用主题，深色不再闪白）

> 内置浏览器原来是「写死浅色」的：白底、`#1F2328` 顶栏、算法深色化恒关。
> 现在它读设置页的「主题外观」，把 auto / light / dark 落到 `uiMode` 上，
> 页面自己切深色皮肤；深色下三层底色都先铺好，加载不再先闪一片白。版本 1.3.23 / 1003023。

## 一、主题从哪来

设置页那一项本来就存在前端：`hub_prefs` 里一条 `gh_settings` JSON 的 `theme` 字段
（`auto` / `light` / `dark`）。新增 `Theme` 把它读出来，三种用法：

| 方法 | 用途 |
| --- | --- |
| `Theme.wrap(ctx)` | 覆盖 `Configuration.uiMode`，`-night` 资源与 `prefers-color-scheme` 一起跟着走；`auto` 时原样返回，系统是权威值 |
| `Theme.isDark(ctx)` | 显式选择优先，`auto` 才看系统配置 |
| `Theme.pageBg/barBg/urlColor` | 顶栏与页面底色（深色 `#0D1117` / `#161B22`，浅色 `#FFFFFF` / `#1F2328`） |

`MainActivity` 与 `WebViewActivity` 都在 `attachBaseContext` 里接这一层。改主界面只是让
**原生那一层**（窗口底色、`-night` 资源）跟设置一致 —— 界面配色本来就是前端 CSS 画的，
`auto` 档的行为与改动前一模一样（`systemIsDark()` 只在 auto 时被调用）。

## 二、强制网页内容配色

| 页面类型 | 谁负责 |
| --- | --- |
| github.com 这类自带深色皮肤的 | `uiMode` 覆盖 → `prefers-color-scheme: dark` 命中 → 用页面自己的深色配色，**不做二次反色** |
| raw 文件、纯文本、没写深色的说明页 | `setAlgorithmicDarkeningAllowed(true)`（原来恒为 `false`）兜底反转 |

两者不冲突：Chromium 只在页面没有深色支持时才启动算法深色化。

## 三、深色加载不闪白

白色来自三处，逐个铺掉：

| 层 | 改前 | 改后 |
| --- | --- | --- |
| 窗口（首帧之前） | `AppTheme` 的 `windowBackground`，而 `values-night` 里写的是 **`@android:color/white`**（注释说要取 `splash_bg`，值却是写死的白） | `values-night` 改回 `@color/splash_bg`（`#010409`）；`WebViewActivity` 再显式 `setBackgroundDrawable(pageBg)` |
| 容器 | `root` / `wrap` 白底 | `Theme.pageBg()` |
| WebView 自身 | 默认白 | `setBackgroundColor(pageBg)` |

## 四、顺带两处

- `WebViewActivity` 的 `configChanges` 去掉 `uiMode`：声明了它，系统深色/浅色切换时 Activity
  不重建，`prefers-color-scheme` 就停在旧值（跟随系统会出现「系统变深、页面还是白的」）。
- `values-night/themes.xml` 的 `windowBackground` 由写死的白改回 `@color/splash_bg`，
  与同文件注释一致 —— 冷启动那一下也不再有白闪。

## 五、验证

| 项 | 结果 |
| --- | --- |
| `assembleRelease` | BUILD SUCCESSFUL（AGP 9.4.1 / Gradle 9.9.2） |
| 清单 | `WebViewActivity` 的 `configChanges=0x400015a0`，已不含 `uiMode(0x0200)` |
| 包内前端 | 核对 30 个文件，0 个问题 |
| 权限 | 仍 8 条 |
| 包信息 | 935 498 字节；`versionCode 1003023` / `1.3.23`；`sdkVersion 35` / `targetSdk 37` / `compileSdk 37` |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可覆盖安装 |

本机没有 adb 设备，WebView 的渲染结果没法在无头环境里截图，只做了编译、清单属性与代码路径核对。

# GitLite v1.3.22（补上通知权限申请）

> 上一版清权限时发现的窟窿：`POST_NOTIFICATIONS` 声明了、也检查了，但从来没申请过。
> Android 13+ 全新安装后它恒为「拒绝」，`NotifWatchReceiver.canNotify()` 直接 false ——
> 后台轮询照跑，抓到的通知一条也发不出来。版本 1.3.22 / 1003022。

## 一、为什么以前一条通知都没有

全工程 `requestPermissions()` 只有 **一处**，还是选图用的（`REQ_MEDIA_PERM`）。
`JsBridge.setNotifInterval()` 只写周期、排 alarm；`NotifWatchReceiver` 发通知前老老实实查
`checkSelfPermission(POST_NOTIFICATIONS)`，于是每次都从 `canNotify()` 返回 false。

系统侧也帮不上：目标 SDK ≥ 33 时，新装的 App 通知权限默认是「未授予」，
不主动 `requestPermissions` 就只能等用户自己进系统设置里翻。

## 二、改成什么时候问

| 时机 | 条件 | 说明 |
| --- | --- | --- |
| 登录成功（`setToken` 非空） | 周期 > 0 | 轮询刚挂上，正要发通知，这时问最不离谱 |
| 设置页改「检测通知周期」 | 新值 > 0 | 用户明确要通知的动作 |

周期 = 0（关闭检测）两条都不问 —— 不为用不到的东西弹框。

**整个安装只弹一次**：首次申请前置 `notifperm-asked` 标记，拒绝后不再骚扰（系统本身在两次
拒绝后也不再弹，剩下的入口就是系统设置）。想重走一遍流程，清应用数据即可。

实现上新增 `JsBridge.ensureNotifPermission()` 与 `REQ_NOTIF_PERM = 4713`，
并在 `NotifWatchReceiver` 加了一个 `enabled(ctx)`（周期 > 0）给调用方判断。
`setNotifInterval` 由 JS 线程调进来，申请本身 `runOnUiThread` 抛到主线程。

## 三、验证

| 项 | 结果 |
| --- | --- |
| `assembleRelease` | BUILD SUCCESSFUL |
| 权限 | 仍 8 条（没有新增，只是终于会用上 `POST_NOTIFICATIONS`） |
| 包内前端 | 核对 30 个文件，0 个问题 |
| 包信息 | 934 402 字节；`versionCode 1003022` / `1.3.22`；`sdkVersion 35` / `targetSdk 37` / `compileSdk 37` |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可覆盖安装 |

# GitLite v1.3.21（清掉用不到的权限与恒假的摄像头回调）

> 清单从 10 条权限收到 8 条，删掉都是「代码里一处引用都没有」的；
> 另删了一段恒为 false 的 WebView 摄像头放行逻辑。版本 1.3.21 / 1003021。

## 一、删掉的两条权限

| 权限 | 为什么是死的 |
| --- | --- |
| `ACCESS_NETWORK_STATE` | 全工程 `ConnectivityManager` / `NetworkCapabilities` / `NetworkInfo` 命中 **0 处**。联网失败靠 `Http.java` 自己的超时与 `socket.isConnected()` 判断，从不读系统网络状态位；`DownloadManager` 与 WebView 也都不需要调用方持有它 |
| `READ_MEDIA_AUDIO` | 选文件的判据是 `isMediaAccept()`：只有**纯** `image/…`、`video/…` 才走系统相册并申请媒体权限，音频与 `*/*`、任意文件一律走 `ACTION_OPEN_DOCUMENT`（系统文件浏览器给 URI 授权，调用方不需要任何读媒体权限）。代码里 `READ_MEDIA_AUDIO` 引用 0 处 |

保留的 8 条及其依据：

| 权限 | 用处 |
| --- | --- |
| `INTERNET` | 全部 GitHub 请求 |
| `VIBRATE` | 下拉刷新 / 长按的 `haptic()` |
| `READ_MEDIA_IMAGES` / `READ_MEDIA_VIDEO` / `READ_MEDIA_VISUAL_USER_SELECTED` | 相册选图选视频（避免「此应用只能访问您选择的照片」空白页） |
| `REQUEST_INSTALL_PACKAGES` | 下载 APK 后直接拉起安装 |
| `POST_NOTIFICATIONS` | `NotifWatchReceiver` 发 GitHub 通知前检查 |
| `RECEIVE_BOOT_COMPLETED` | `BootReceiver` 开机 / 覆盖安装后重排轮询 |

## 二、删掉恒为 false 的摄像头放行

`MainActivity` 里那段 `onPermissionRequest` 是给「扫一扫」`getUserMedia` 用的，判断链条是
「页面要 `RESOURCE_VIDEO_CAPTURE` **且** 已持有 `CAMERA` 权限 → 放行」。但：

- 页面里 `getUserMedia` / 扫码相关代码命中 **0 处**，入口早删了；
- 清单里从来没有 `CAMERA`，`checkSelfPermission` 恒返回 `DENIED`。

等于写了几十行、每次都走到 `request.deny()`。`WebChromeClient` 默认实现本来就是拒绝，整段删除后行为完全一致。

## 三、验证

| 项 | 结果 |
| --- | --- |
| `aapt dump permissions` | 由 10 条降为 **8 条**，逐条与上表一致 |
| `assembleRelease` | BUILD SUCCESSFUL |
| 包内前端 | 核对 30 个文件，0 个问题 |
| 包信息 | 934 → 933 934 字节；`versionCode 1003021` / `versionName 1.3.21`；`sdkVersion 35` / `targetSdk 37` / `compileSdk 37` |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可覆盖安装（去掉权限后系统不会要求重新登录） |

# GitLite v1.3.20（targetSdk 37 / Android 17；返回键迁到 dispatcher；去掉大屏适配）

> 三件事：只做手机端（删掉宽屏那一套布局、关掉分屏/自由窗口）、返回键迁到
> `OnBackInvokedDispatcher`（36 起系统不再调 `onBackPressed`）、工具链升到
> AGP 9.4.1 + Gradle 9.9.2 并把 compileSdk/targetSdk 抬到 37。
> 版本号 1.3.20 / versionCode 1003020。

## 一、先砍掉大屏那一套

| 位置 | 删掉的东西 |
| --- | --- |
| `app.css` | `@media (min-width: 720px)` 整个块（内容列限宽 900、`#tabbar` 560、`.sheet` 640、`.toast` 560、`.fab` 跟随内容列）＋ `@media (orientation: landscape) and (min-width: 720px)` 的刘海补齐；`--ui-scale` 变量与 **137 处** `calc(Npx * var(--ui-scale, 1))` 全部还原成 `Npx` |
| `app.js` | `App.applyDeviceClass()`（写 `data-device` / `data-sw` / `data-form` / `--ui-scale`，读 `deviceInfo().splitPane` 与 `__GitLiteSplitPane`）＋ 它在启动、`resize`、`orientationchange`、`onResume`、`pageshow`、快照恢复里的 8 处调用；`App.deviceSummary()`（「普通形态 / 展开形态 · 左右双栏」） |
| `page-user.js` | 设置页「当前形态」整行＋点击后那句「设备识别：…（宽×高 dp）」提示 |
| `AndroidManifest` | `android:resizeableActivity="true"` → **`false`**：不参与分屏 / 自由窗口 / 折叠屏左右双栏 |

「左右双栏」这一档本来就是死的：原生侧从没有 `FoldableSplit`，`deviceInfo()` 里也没有
`splitPane` 字段，`data-form` 没有任何 CSS 规则读它 —— 等于每次启动白算一遍属性，设置页
还永远显示「普通形态」。

顺带说明：那 137 处 `calc(Npx * var(--ui-scale, 1))` 的值一直恒等于 `Npx`（`--ui-scale` 早被
固定成 1），替换后像素级不变；`#tabbar` 的基础 `max-width: 520px` 保留，所以手机横屏下
底栏依然居中不拉满，实测 900×420 视口 `tabW=520`、内容宽 868。

## 二、返回键：targetSdk 36 起必须走 dispatcher

36 起预测性返回强制开启，`onBackPressed()` 不再被系统调用，`android:enableOnBackInvokedCallback`
这个豁免也一并取消。两个页面因此改成注册回调：

| 页面 | 改前 | 改后 |
| --- | --- | --- |
| `MainActivity` | `@Override onBackPressed()`：全屏视频先退全屏 → 前端 `App.handleBack()` 异步判层 → 两层都没消费则 `confirmExit()`（2 秒内再按才退出） | 同一套逻辑搬进 `handleBack()`，`onCreate` 里 `getOnBackInvokedDispatcher().registerOnBackInvokedCallback(PRIORITY_DEFAULT, this::handleBack)` |
| `WebViewActivity` | `@Override onBackPressed()`：全屏先退、`canGoBack()` 则 `goBack()`、否则 `super` | 同上，末了 `finish()` |

两处 `super.onBackPressed()` 都换成 `finish()`（默认实现本来也是 finish）。
`onBackPressed` 的 `@Override` 一并删掉 —— 在 36+ 上它永远不会被调用，留着就是死代码。

## 三、工具链抬到 AGP 9

| 项 | 1.3.19 | 1.3.20 |
| --- | --- | --- |
| AGP | 8.6.1 | **9.4.1** |
| Gradle | 8.7 | **9.9.2** |
| compileSdk / targetSdk | 35 / 35 | **37 / 37**（Android 17） |
| build-tools | 34.0.0 | **37.0.0** |
| JDK | 17 | 17（AGP 9 的最低要求仍是 17） |

AGP 9 删掉了四个老开关，留着会在 apply 阶段直接失败（第一次试就是卡在
`android.defaults.buildfeatures.buildconfig`），已从 `gradle.properties` 一并删掉：

```
android.useAndroidX / android.enableJetifier /
android.defaults.buildfeatures.buildconfig / android.nonFinalResIds
```

`BuildConfig` 仍由 `app/build.gradle` 里显式的 `buildFeatures { buildConfig true }` 打开，
`JsBridge` 里 `BuildConfig.VERSION_NAME` 那处不用改。

## 四、验证

| 项 | 结果 |
| --- | --- |
| `assembleRelease` | BUILD SUCCESSFUL（AGP 9.4.1 / Gradle 9.9.2） |
| `aapt dump badging` | `sdkVersion:'35'` / `targetSdkVersion:'37'` / `compileSdkVersion='37'`，`platformBuildVersionName='17'` |
| 清单 | `resizeableActivity=0x0`（false） |
| 权限 | 与 1.3.19 逐条 diff **无差异** |
| 包内前端 | 核对 30 个文件，0 个有问题 |
| 14 路由冒烟 | `ERRS[0]`、`NODES 37` |
| 设置页 | 「当前形态」行已消失，其余行距与顺序不变 |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可直接覆盖安装 |

包体 926 608 → 934 806 字节（+8 KB：AGP 9 的 R8 与资源优化策略差异）。

# GitLite v1.3.19（代码高亮终于生效；大文件不再卡；包体 −31%）

> 这一版有三件事：语法高亮其实一直是坏的（vendor 打包方式导致 API 挂在 `.default` 上），
> 顺手修掉；认不出语言的文件不再调 `highlightAuto` 去猜（那是把三十来套语法全试一遍）；
> 只读预览只高亮要显示的那 4000 行。另外删掉一张 426 943 字节的死图。
> 版本号 1.3.19 / versionCode 1003019。

## 一、语法高亮从来没生效过

`vendor/highlight.min.js` 是打包器的产物，真正的 API 挂在 `.default` 上：

```
window.hljs                        → { default: { highlight, highlightAuto, getLanguage, … } }
window.hljs.getLanguage            → undefined
```

而三处调用都写成 `hljs.getLanguage(...)` / `hljs.highlight(...)`，必然抛 `TypeError`，
被各自的 `catch` 吞掉后退化成纯文本 —— 所以代码页一直是「行号 + 黑字」，从来没上过色。
现在在 `index.html` 引入之后加一行解包：

```html
<script>if (window.hljs && !window.hljs.highlight && window.hljs.default) window.hljs = window.hljs.default;</script>
```

实测 `Demo.java` 12 行出 27 个 `hljs-*` span，关键字、字符串、数字都按 GitHub 配色上色
（浅色/深色两套 CSS 本来就都在，只是之前没有 span 可染）。

## 二、认不出语言不再猜

| 文本量 | `hljs.highlight(language)` | `hljs.highlightAuto()` |
| --- | --- | --- |
| 500 行 | 150 ms | **1 539 ms** |
| 2 000 行 | 261 ms | **4 931 ms** |
| 4 000 行 | 549 ms | **17 650 ms** |
| 50 KB | — | 1 416 ms |
| 200 KB | — | 2 730 ms |

（同一台机器实测；手机 CPU 还要乘 3~5。）原来 `page-repo` 只在 `text.length < 200000`
时才猜，`md.js` 干脆没有闸门；`LICENSE`、`Makefile`、`.env` 这类认不出扩展名的文件全走这条路。

现在**一律不猜**：认不出语言就按纯文本渲染。语言表也补全到「包内真有的 31 种」
（bash c cpp csharp css diff dockerfile go gradle graphql ini java javascript json kotlin
markdown objectivec perl php python r ruby rust scala scss shell sql swift typescript xml yaml），
新增 `toml/ini/conf/env`、`diff/patch`、`graphql`、`dockerfile`、`scala`、`r`、`mm`、`less→css` 等，
`Dockerfile` 这类没有扩展名的按文件名认。Gist 页的 `f.language` 是给人看的名字
（`JavaScript`、`C++`、`Shell`），也归一后再高亮。

## 三、大文件只高亮要显示的部分

只读预览本来就只画 4000 行（`MAX_CODE_ROWS`），但高亮是对**全文**做的 —— 一个 5 MB 的
`vendor.min.js` 有几万逻辑行，先全文高亮一遍再把 99% 丢掉。现在先按行掐头再高亮，
真实总行数交给 `codeRowsHtml` 拼那句「仅显示前 N / M 行」。

实测 5 MB / 5 万行：**1 538 ms** 出首屏、4000 行、64 000 个 span，末尾写「仅显示前 4000 / 50000 行」；
200 KB / 3 400 行的无扩展名文本 **394 ms**（改前这条路是 `highlightAuto`，同量级 2.7 s 起步）。

## 四、删掉那张死图，包体 −31%

`assets/web/img/tips.png` 426 943 字节，全站 grep 不到任何一处加载它（只在注释里当示例路径），
是早期「赞赏码」留下的。删掉后：

| 项 | 1.3.18 | 1.3.19 |
| --- | --- | --- |
| APK | 1 351 429 字节 | **926 608 字节** |
| 包内前端文件 | 31 个 | 30 个 |

## 五、验证

| 项 | 结果 |
| --- | --- |
| `assembleRelease` | BUILD SUCCESSFUL |
| 包内前端 | 核对 30 个文件，0 个有问题 |
| 14 路由冒烟 | `ERRS[0]`、`NODES 37` |
| 高亮生效 | `Demo.java` 12 行 / 27 个 `hljs-*` span；2000 行 JS / 32 000 个 |
| 签名 | 证书 SHA-256 `d824a1d4…1dd88`，可直接覆盖安装 |

# GitLite v1.3.18（minSdk 24 → 35：删掉全部不可达的兼容分支）

> 上一版把 targetSdk 抬到 35，这次把 **minSdk 一起抬到 35** —— 真机已是 Android 17，
> 不再照顾 Android 15 以下机型。于是「所有运行设备都 ≥ 35」成立，那些为 7.0–14 写的
> 分支一条都走不到，全部删掉。版本号 1.3.18 / versionCode 1003018。

## 一、动的是哪一类代码

全工程 5 个 Java 文件里共有 **37 处 `Build.VERSION.SDK_INT` 判断**，现在 **0 处**：
Java 侧 +179 / −376 行（净减 197 行），Manifest 再减 3 行。

| 文件 | 删掉的东西 |
| --- | --- |
| `MainActivity` | `setSystemUiVisibility(LAYOUT_FULLSCREEN\|LAYOUT_STABLE)`（35 起强制 edge-to-edge，写了也是冗余）、只在 P 才设的 `layoutInDisplayCutoutMode=SHORT_EDGES`（35 默认就是 `ALWAYS`）、`setSafeBrowsingEnabled` 的 O 判断、深色只留 `setAlgorithmicDarkeningAllowed(false)` |
| `WebViewActivity` | insets 监听里 API < 30 的 `getSystemWindowInset*` 分支、`setAcceptThirdPartyCookies` 的 LOLLIPOP 判断、深色同上 |
| `JsBridge` | `setStatusBar` 三层版本判断（只留图标深浅 + 三键导航的 `setNavigationBarColor`）、`haptic` / `openInstaller` 的候选分支、`registerReceiver` 直接 `RECEIVER_EXPORTED`、相册权限只走 `READ_MEDIA_*`、存相册只走 MediaStore 两段式、`downloadedFileSize` / `purgeExistingInDownloads` 只走 MediaStore、`bottomInsetPx` 只走 `WindowInsets` 实测 |
| `NotifWatchReceiver` | `FLAG_IMMUTABLE` 直接或进去、`setAndAllowWhileIdle` 去掉旧 `set` 兜底、`canNotify` 直查通知开关 + `POST_NOTIFICATIONS`、通知渠道不再判断 `< 26` |
| `FilePick` | 删掉 `needsLegacyPermission()`（已无调用者） |
| `AndroidManifest` | 删 `WRITE_EXTERNAL_STORAGE(maxSdk 28)`、`READ_EXTERNAL_STORAGE(maxSdk 32)` 两条在 35 上永远不会被授予的死权限（`READ_MEDIA_*` 与 `READ_MEDIA_VISUAL_USER_SELECTED` 保留） |

`JsBridge` 里还顺带删掉两个已无用的工具方法：`ensureDownloadDir()`（分区存储时代 App 建不了公共目录，
调用点只剩一处）与 `collectFilesRec()` 两个重载。注释同步改到与代码一致 —— 相册「三级降级」改成两级、
工具方法清单去掉 `ensureDownloadDir`、覆盖重名那段不再提「Android 9 及以下那支」、
`ensureMediaPermission` 里重复的 `if (need.isEmpty()) return true;` 合并成一句。

## 二、验证

| 项 | 结果 |
| --- | --- |
| `compileReleaseJavaWithJavac` / `assembleRelease` | BUILD SUCCESSFUL |
| 包内 SDK 声明 | `sdkVersion:'35'`、`targetSdkVersion:'35'`、`compileSdkVersion='35'` |
| 权限 diff（对 1.3.17） | 只少上面两条 `*_EXTERNAL_STORAGE`，其余逐条一致 |
| 签名证书 SHA-256 | `d824a1d4…1dd88`（未换，可直接覆盖安装） |
| 包内前端 | 核对 31 个文件，0 个有问题 |
| 14 路由冒烟 | `ERRS[0]`、`NODES 37` |

## 三、体积为什么反而 +92 KB

`classes.dex` 这次是 **Stored（不压缩）** 存的，1.3.17 还是 Deflate：minSdk 抬到 35 后 AGP 换了
打包策略，dex 不再压进包（省掉安装/首启时的一次解压）。于是 dex 实际从 196 920 缩到 188 340 字节，
包里却是 95 925 → 188 340，APK 1 259 097 → 1 351 429 字节。内容层面净删了代码，不是功能变多。

## 四、代价

minSdk 35 意味着 **只能装到 Android 15 及以上**。Android 14 及更低的机器会直接被安装器拒绝
（`INSTALL_FAILED_OLDER_SDK`），不是闪退、不是功能缺失，是装不上。自用、真机 Android 17，这点无影响。

# GitLite v1.3.17（targetSdk 34 → 35：升到 Android 15 行为档）

> 应用信息里显示 `api34-a14`，也就是 targetSdk 34。这次抬到 35（Android 15），
> 只抬一档、不动 36 —— 36 起系统不再调用 `onBackPressed()`，本应用的应用内返回会直接失效。
> 版本号 1.3.17 / versionCode 1003017。

## 一、抬 target 是三个数字一起抬

targetSdk 不能单独改：compileSdk 必须 ≥ targetSdk，而 compileSdk 35 又要求 AGP ≥ 8.6.0、
AGP 8.6 又要求 Gradle ≥ 8.7。

| 项 | 改前 | 改后 |
| --- | --- | --- |
| compileSdk / targetSdk | 34 / 34 | **35 / 35** |
| AGP | 8.1.4 | **8.6.1** |
| Gradle | 8.2 | **8.7** |
| JDK | 17 | 17（不变） |
| build-tools | 34.0.0 | 34.0.0（AGP 8.6 的下限仍是它，没必要多下一份） |
| SDK 平台 | 只有 android-34 | 补装 `platforms;android-35` |

## 二、35 带来的实际变化，与这次的处理

targetSdk 35 对这类「纯 WebView 壳」只有一条硬变化：**非浮窗窗口强制 edge-to-edge** ——
状态栏、手势导航条一律透明，内容铺到栏底下，`windowOptOutEdgeToEdgeEnforcement` 只给 35 留了个临时豁免。
这条对两个 Activity 的处理不一样：

| 页面 | 改前行为 | 35 之后 | 处理 |
| --- | --- | --- | --- |
| `MainActivity`（主界面） | 早就 `SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN` 全屏画，状态栏透明、insets 由 `JsBridge` 量给前端 `--safe-t/--safe-b` | 完全一样（本来就 edge-to-edge） | 不动 |
| `WebViewActivity`（应用内浏览器） | 没有 fullscreen 标志，靠窗口默认留白躲开系统栏 | 被强制铺满 → 深色顶栏被状态栏压住、网页底部被导航条盖住 | **新增 insets 补偿**：给 root 装 `setOnApplyWindowInsetsListener`，把 `systemBars | displayCutout` 的四边作为内边距（值没变就不 setPadding，避免派发环）。回到 34 时窗口自动躲栏的样子 |

另外两条 35 的规则本应用天然满足，不用改：非浮窗 `layoutInDisplayCutoutMode` 默认变 `ALWAYS`
（`MainActivity` 早就显式写 `SHORT_EDGES`，行为沿用旧的）；16 KB 页大小与前台服务类型（包里没有任何
`.so`、也没有前台服务）。`setNavigationBarColor` 在 35 被废弃，但三键导航下仍生效 ——
`JsBridge` 那句底部实色只影响三键，手势导航本来就走前端留白。

## 三、为什么停在 35，不上 36

targetSdk 36 起：**预测性返回默认开启，`onBackPressed()` 不再被调用、`KEYCODE_BACK` 不再分发**。
本应用的应用内返回（`MainActivity.onBackPressed` 先退 WebView 历史再关弹层、`WebViewActivity.onBackPressed`）
全部吊在这上面，升 36 等于一次装到 Android 16 机器上就没有返回。要上 36 得先把这些迁到
`OnBackInvokedDispatcher`（或在清单里写 `enableOnBackInvokedCallback="false"` 临时豁免），
那是另一个改动，这版不掺。

## 四、验证

| 项 | 结果 |
| --- | --- |
| `aapt dump badging` | `sdkVersion:'24'` `targetSdkVersion:'35'` `compileSdkVersion='35'` |
| 权限清单 | 与 1.3.16 逐条 diff，**无差异**（没有因 AGP 升级多出注入权限） |
| 签名 | 证书 SHA-256 仍是 `d824a1d4…1dd88`，可直接覆盖安装 |
| 包内前端 | 核对 31 个文件，0 个有问题 |
| 前端回归 | 14 条路由冒烟 `ERRS[0]` / `NODES 37` |

包信息：`com.githublite.app` 1.3.17 / 1003017，APK 1 259 097 字节，SHA-256 `7c09a01a…a66f`，
源码包 7 511 737，SRC_SHA256 `f177390b…9a38`。

# GitLite v1.3.16（Key 先验后存；新增通道不预填 https://；工作流面板浓度审计）

> 填了错的 Key 也被存下来，下次启动照样拿它去请求 —— 验证失败应该什么都不留。
> 另两条：新增通道的输入框里预先塞了一段 `https://`，得先删掉再打字；
> 「手动触发工作流」那层面板的浓度是否跟全局透明度同步，这次逐元素量了一遍。
> 版本号 1.3.16 / versionCode 1003016。

## 一、翻译引擎的 Key：验证通过才落盘

DeepL Key 与百度「APP ID + 密钥」原来是**先 `prefSet` 再拿一句话去试**。试失败时存档已经被改掉了，
面板上还显示「未填 Key」，实际偏好里躺着一个错值。现在改成先验后存：

| 输入 | 行为 |
| --- | --- |
| 留空 | 直接清空存档（不联网验证），DeepL 提示「已清空 DeepL Key」 |
| 非空 | 只弹「正在验证 Key，通过后才保存…」，用**候选 Key 直接发探针请求**（DeepL `text=hello` + 目标语言，百度 `hello`） |
| 探针通过 | 才 `prefSet` + `resetPool()`（池子重建，下一句就用新 Key） |
| 探针失败 | 弹「DeepL Key 验证失败，未保存：…」/「百度翻译验证失败，未保存：…」，存档一个字段都不动 |
| 百度只填 APP ID、密钥留空 | 保留原半步：存 APP ID、清 KEYS，提示「已保存 APP ID，还没填密钥」 |

DeepL 的 `switchHost`（api-free ↔ api）也挪到「第二次验证真的通过」之后才写 `KEY_DEEPL_HOST`，
不会再出现「因为一个错 Key 就把域名偏好改掉」。

## 二、新增通道的地址框不再内置 `https://`

新建时 `value` 为空（占位符仍是 `https://ghproxy.example.com/`），直接就能打字。协议头改成保存时补：
没有 `://` 就前缀 `https://` 再按原 `^https?://` 校验 —— 所以只敲 `ghproxy.example.com/` 也能存，
`ftp://…` 之类照旧被拦。编辑已有通道仍然回填原值。

## 三、工作流面板的浓度：逐元素量过，与全局同 token

只审计、没改代码。`--surface-d → --surface-a → --surface / --field / --code-surface` 一条链，
在三档滑值下逐元素取 computed background：

| 元素 | 浅色（t=0.05 / 0.42 / 0.95） | 深色 |
| --- | --- | --- |
| 页面参照 `.set-group` | `rgba(255,255,255, .95 / .58 / .05)` | `rgba(50,50,52, 同值)` |
| 触发构建的 `.sheet` 与其 `.list` | 与上行**逐值相同** | 同 |
| 子面板 `.del-target`、`select.input`（`--field`） | `.76 / .067` 一类（= 面值 ×1.31），与页面输入框一致 | 同比例 |
| 中性按钮 `.btn`（`--glass-btn`） | 恒 `rgba(0,0,0,.043)` | 恒 `rgba(255,255,255,.09)` |

结论：面、输入框、列表全跟着滑块走，用的是同一套 token；唯一不随滑块的是中性按钮那层薄纱，
而它全应用只有这一条 token（`--glass-btn`），不是这个面板特有的偏差，因此这轮不动。
附带事实：弹层里的 `.list` 与 `.sheet` 都取 `--surface`，两层叠加等效浓度约 `1-(1-a)²`（.58 档 ≈ .82），
是「弹层内 `.list`」的共性，非该面板独有。

包信息：`com.githublite.app` 1.3.16 / 1003016，APK 1 259 176 字节，SHA-256 `bb585bd9…4223`，
源码包 7 508 539，SRC_SHA256 `206b1fca…ef78`。

# GitLite v1.3.15（就地编辑保留行号；手动触发工作流的面板并回全局列表）

> 双击进就地编辑后行号整列消失 —— 代码变成一块没刻度的 textarea。
> 另查了「手动触发工作流」拉起的那层面板：行尾箭头吊在行顶、路径字号比全局小一号、
> 说明文字写死中文、几条工作流也铺满一屏。
> 版本号 1.3.15 / versionCode 1003015。

## 一、就地编辑也有行号了

以前就地编辑是把 `.code-lines` 整个换成一个 textarea，行号列跟着一起没了。现在不另写一套：
直接复用「编辑」页那套 `.editor` —— 底下是高亮层（行号就是这层的 `.ln`），上面是 `color:transparent`
只留光标的 textarea。两层同字体、同行高、同内边距，折行规则也一致，所以行号和正文永远对得上。

新增 `.editor.quick` 只改三件事：去掉 62vh 上限、`min-height:100vh`、内层不滚 ——
滚动权仍归 `#view`（1.3.13 那条不能回退）。`paintHl` 与 `fit` 一起按帧合并，
连打时不至于每个字符重排两遍；「不换行」开关键同时切高亮层的 `.wrap`；
不换行时正文横向滚，高亮层跟着 `translateX`，行号不会跟字错位。

**实测**（无头 420×900，真前端 + 桩 `window.API`）：

| 项目 | 结果 |
| --- | --- |
| 120 行文件 | 行号 1…120 全在，行高 20.8px = textarea 行高 |
| 对齐 | 数字右缘 52px = 正文左缘 52px；第 20 行行顶 405.14px = 10 + 19×20.8 |
| 长行折行 | 高亮行高 125px（6 行），textarea 同步 |
| 输入到 3 行 | 行号变 1,2,3；取消后回到 120 行、编辑器消失、底栏回来 |

## 二、手动触发工作流：面板与工作流列表并回全局

那一层原来是 `.sheet{full:true}` + 裸图标行尾：

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 行尾箭头 | 裸 `icon('chevron-right')`，`.list-row` 是 `align-items:flex-start`，箭头比行心高 9px | 包进 `.row-acts`（自带 `align-self:center`），偏移 0 |
| 路径字号 | `row-desc mono tiny` = 12px，比全局每处 `.row-desc` 小一号 | `row-desc mono` = 13px |
| 类图标 | 16 | 15，与「仓库分析」等面板同一档 |
| 说明文字 | 写死中文「选择一个工作流…」 | 走 `I18n.t`，英文态「Pick a workflow, then choose the branch to build from.」 |
| 弹层高度 | `full`，三条工作流也铺满一屏（高约 750px） | 按内容长，351px；工作流多时在 `.sheet-body` 内滚 |

同页那颗「工作流：全部」筛选按钮也写死过中文，一并改成 `I18n.t('工作流：') + I18n.t('全部')`
（两个键都在表里，没新增），英文态显示 `Workflow: All`。词条表 1 486 条无重复键。

14 条路由冒烟 `ERRS[0]`（节点 37），包内前端 31 文件 0 问题。
APK 1 258 544 字节，SHA-256 `b1b967fa…1b43`，源码包 7 506 195，
SRC_SHA256 `6852b9fb…64e2`。

# GitLite v1.3.14（编辑时收起底栏，「提交更改」改成「下一步」）

> 双击文件进就地编辑以后，底部那条应用导航栏还杵在最下面，正压着正文；
> 工具条上原来那颗「提交更改」一点就直接 PUT —— 跟仓库页「编辑」按钮打开的编辑页
> 是两套入口、两套提交逻辑。这一版把底栏收走，把那颗按钮改成「下一步」，
> 把改好的内容原样交给编辑页，提交只剩一条路。
> 版本号 1.3.14 / versionCode 1003014。

## 一、编辑态不显示底部导航栏

`html[data-editing="1"]` 一条规则收起三样东西：`#tabbar`、悬浮的「新建」`#fab`
（它跟底栏一样是浮在正文上面的一层），并把 `#view` 的底部留白从 94px（让开底栏）
收到 24px 的裸边距。进入就地编辑、进入编辑页时都会挂上这个属性。

换页统一复位：`Router.render()` 开头摘掉 `data-editing`。所以从编辑页按返回、或跳到任何
别的页面，底栏都自己回来 —— 不会出现「底栏消失且叫不回来」。

| 状态 | `#tabbar` | `#view` 底部留白 |
| --- | --- | --- |
| 普通页面 | flex | 94px |
| 就地编辑 / 编辑页 | none | 24px |
| 从编辑页跳去别处 | flex | 94px |

## 二、「提交更改」→「下一步」

就地编辑的工具条现在只有三颗：`不换行` / `取消` / `下一步`。

- **内容没改**：toast「内容没有变化」，留在就地编辑，一个请求都不发。
- **内容改了**：把正在编辑的正文和这份文件当前的 `sha` 一起交给「编辑」页
  （`startInlineEdit(repo, ref, path, box, {text, sha})`）—— 编辑页打开就是带着你改好的内容，
  提交信息、目标分支、字数统计都在。
- `sha` 是关键：编辑页的 PUT 必须带它，缺了就是 422。就地编辑进页时已经把 sha 记下来，
  只有拿不到的时候才补读一趟原文。

这样提交只剩编辑页一个入口，同一次提交不会有两份实现各写一遍。

## 三、实测

无头 420×900，真前端 + 桩 `window.API`（仓库页的 GitHub 请求在无头里全走不通）：

| 分支 | 结果 |
| --- | --- |
| 双击进入 | 工具条 `不换行 / 取消 / 下一步`，`#tabbar` = none，`data-editing` = 1 |
| 未改动点「下一步」 | toast `内容没有变化`，仍在就地编辑 |
| 点「取消」 | `data-quick` 摘掉，`#tabbar` 回 flex，属性清空 |
| 改动后点「下一步」 | 编辑页 `#ie-body` 带着改动，`#ie-msg` / `#ie-branch` 都在，底栏仍 none |
| 编辑页再改 + 填信息 + 提交 | PUT 带 `sha=sha123`、`message`、`branch=main`，内容含两处改动 |
| 编辑页提交完换页 | `data-editing` 已清空，底栏回来 |

14 条路由冒烟 `ERRS[0]`（节点 37），包内前端 31 文件 0 问题。
APK 1 257 692 字节，SHA-256 `05aa7676…fe49`，源码包 7 503 955，
SRC_SHA256 `f896fd01…0189`。

# GitLite v1.3.13（就地编辑区不再封顶：整页能滚，顶部那几排能滑走）

> 双击文件进编辑后，编辑框上方的面板最多只能滑到某一条线，再往上推不动 ——
> 编辑区永远只剩半屏。原因不在面板，在编辑框：它被 `max-height:70vh` 封着，
> 整页高度正好等于一屏，`#view` 压根没有可滚的余量。
> 版本号 1.3.13 / versionCode 1003013。

## 一、编辑框跟着内容长高

原来就地编辑的 textarea 写的是 `min-height:60vh; max-height:70vh`。一屏之内：
标题行（约 60）+ Star/关注/Fork（约 60）+ 页签（约 47）+ 文件名条（约 40）+
工具条（约 44）≈ 250，加 70vh 正好把视口填满 —— 页面可滚距离实测只有 **25px**，
所以「再也推不上去」是页面根本滚不动，不是某一层被钉住了。

现在：去掉上限，textarea 长到内容那么高，滚动权交回 `#view` 一个容器
（内层不再自己滚，手势只有一套）；另留 `min-height:100vh`，短文件也能把上面几排顶出屏幕。

| 文件 | 改前可滚 | 改后可滚 | 滚到底时标题行位置 |
| --- | --- | --- | --- |
| 30 行 | 25px | 387px | 屏外（-323px） |
| 400 行 | 25px | 7 826px | 屏外 |

## 二、进入编辑时把光标那行顶到 1/3

`UI.editReveal(ta, at)`：按 `at` 数出光标在第几行，把 `#view` 滚到让那一行落在
可视区三分之一处；`.tabs` 是 sticky 吸顶的，算的时候把它的高度让开，否则光标
正好压在页签底下。键盘弹完（260ms）再补一次，对应 app.js 里那套 `--kb` 的节奏。

不连续监听 `visualViewport` —— 之前那个编辑面板就是因为逐帧追视口平移，抖得没法用。

## 三、顺手改的两处配套

- `fitTextarea` 连打时按帧合并（`requestAnimationFrame`），8 万像素高的盒子不必每个
  字符都重排一次；换行开关切换后重算一次（wrap 下长行会多占好几行）。
- `app.js` 的键盘兜底 `ensureVisible` 跳过 `[data-grow]`：比可视区还高的控件，
  算出来的 delta 一定超出可滚范围，最后掉进 `scrollIntoView(center)`，把光标甩到看不见的地方。

**实测**（无头 420×900，`qe.html` 复刻文件页骨架：标题 / Star 三连 / 页签 / 文件名条 /
工具条 / 代码区）：改前两档（30 行、400 行）可滚距离都是 25px；改后 387px / 7 826px，
滚到底时标题行到 -323px / -7 762px（屏外），页签仍在顶（sticky，64px）。400 行文件
把光标放在第 60 行，`editReveal` 之后 `scrollTop` 1 194，光标落在视口 371px（约 41%）。
14 条路由冒烟 `ERRS[0]`（节点 37），包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.13 / 1003013，APK 1 256 780 字节，SHA-256 `8a75c2ad…79d1`，
源码包 7 501 683，SRC_SHA256 `12fea617…f518`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.12（切换型控件选中态有颜色了，面浓度不动）

> 分段控件、页签、两档平分条、克隆面板那三段，选中格原来和未选格**同一种字色**，
> 只差一层白药丸 —— 浅色玻璃上几乎分不出哪格是选中的。现在选中的字换强调色，
> 面一律不动（`--surface-a` 还是 .58，`--field` 还是那么透）。
> 版本号 1.3.12 / versionCode 1003012。

## 一、新增一个字色令牌 `--accent-ink`

`--accent`（浅 #3482ff / 深 #277af7）是给**实底**配的：压在浅色玻璃上偏亮、压在深色
玻璃上偏暗，两头当字都不够读。所以字色单独一条，只换色相、不碰任何面的浓度：

```css
:root                  { --accent-ink: #1f6fe8; }
html[data-theme="dark"] { --accent-ink: #6aa8ff; }
```

和 `--on-accent`（accent 实底上的白字）是一对：一个是「accent 当底」时的字，一个是
「accent 当字」时的色。以后要换主色，这两条一起换就够。

## 二、四处选中态接上它

| 控件 | 原来 | 现在 |
| --- | --- | --- |
| 分段控件 `.seg`（排序栏、明暗、语言…） | 字 `--fg`，只靠 `--field` 药丸 | 字 `--accent-ink` + 600，药丸不变 |
| 页签 `.tabs`（代码 / Actions / 发布 / 更多） | 字 `--fg` + accent 下划线 | 字 `--accent-ink` + 下划线 |
| 两档平分条 `.tabs.pair`（仓库 / Gist） | 字 `--fg`，药丸 | 字 `--accent-ink`，药丸不变 |
| 克隆面板 `.clone-seg`（HTTPS / SSH / 下载 ZIP） | 字 `--fg` + accent 底边 | 字 `--accent-ink` + 底边 |

`.chip.active`（筛选胶囊）本来就是 accent 实底 + 白字，没动；`--on-accent` 那条对比度
比把字改灰强，属于「已经是配色的」那一类。

## 三、不影响透明度

这次只加了 `color`，没有新增任何底色：`.seg button.active` 仍是 `background: var(--field)`，
`.tabs.pair` 同；实测两套主题下 `--surface-a` 都是 `.58`，浅色 `.field` =
`rgba(255,255,255,.76)`、深色 `.field` = `rgba(69,69,72,.58)` —— 和 1.3.11 逐字一致。

**实测**（无头 420×760，两套主题各渲染一遍）：选中格字色浅色 `rgb(31,111,232)`、深色
`rgb(106,168,255)`，字号权重 600；`.tabs` 那条底色仍是透明（只有下划线）。14 条路由冒烟
`ERRS[0]`（节点 37），包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.12 / 1003012，APK 1 255 048 字节，SHA-256 `66ed8686…54bb`，
源码包 7 498 497，SRC_SHA256 `10db754d…96e4`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.10 → v1.3.11 之间：行号列栏宽真的跟着位数走（1~3 位），3 位封顶

> v1.3.10 把行号列锁成「3 位数字」那点固定宽度（4.1em）—— 短文件也白留两位的空。
> v1.3.11 改成**位数以内自适应、3 位封顶**：9 行是 1 位宽、99 行 2 位、999 行以上 3 位；
> 超过 3 位不再加宽，改成缩字号把数字塞进 3 位的位置。
> 版本号 1.3.11 / versionCode 1003011。

## 一、三档宽度，第四档开始缩字

宽度不再写死一个值，而是由 JS 写两个自定义属性，CSS 照算：

- `--ln-d` = 列里要放几位数字（`1`~`3`，`U.lnDigits(n)` 算，`Math.min(3, 位数)`）
- `--ln-k` = 字号系数（`U.lnK(n)` 算，≤3 位是 1，4 位 .75、5 位 .6、6 位 .5）

```css
.crow .ln { width: calc((1.1em + var(--ln-d, 3) * 1em) / var(--ln-k, 1)); }
```

两个值由 `U.lnCols(n)` 一起拼成 `--ln-d:3;--ln-k:0.75`，文件页与 Markdown 代码块各写一处
（原来各写 `--ln-k`，现在换成 `lnCols`，不会出现「一边自适应一边没跟上」）。

`em` 跟着**自己的**字号走，所以宽度要除以 `--ln-k`：4 位档字号 .75、列宽也乘回 1/.75，
px 宽度仍是 3 位那一档 —— 数字缩小塞进去，代码正文的起点就不动。

| 行数 | `--ln-d` | `--ln-k` | 数字字号 | 列宽 | 正文起点 |
| --- | --- | --- | --- | --- | --- |
| ≤ 9 | 1 | 1 | 13px | 27.3px | 41.3px |
| 10–99 | 2 | 1 | 13px | 40.3px | 54.3px |
| 100–999 | 3 | 1 | 13px | 53.3px | 67.3px |
| 1000–9999 | 3 | .75 | 9.75px | 53.3px | 67.3px |
| ≥ 10000 | 3 | .6 / .5 | 7.8 / 6.5px | 53.3px | 67.3px |

**实测**（无头 420×760，`codemock` 源码视图样张）：四档列宽 27.3 / 40.3 / 53.3 / 53.3px，
`scrollWidth == clientWidth`（数字没被裁掉），行高都是 20.8px（缩字号不动行距）；
`U.lnCols(9/99/999/4000/100000)` 依次 `1;1` / `2;1` / `3;1` / `3;0.75` / `3;0.5`。
Markdown 那条真实渲染路径（12 行围栏块）量到 `--ln-d:2`、列宽 40.3px。14 条路由冒烟
`ERRS[0]`（节点 37），包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.11 / 1003011，APK 1 254 824 字节，SHA-256 `aefb9190…8ea8`，
源码包 7 497 085，SRC_SHA256 `32880e64…287a`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.10（「已点/阈值」挪到该在的地方：我的页「清除缓存」也显示）

> 上一版把「还差几下触发」写在了设置页那行，用户要的是「我的」页那颗
> 「清除缓存」按钮右侧；并且两处要统一成 **已点/阈值**（如 `7/20`）。
> 版本号 1.3.10 / versionCode 1003010。

## 一、两处同一份数：`已点/阈值`

改的是「写在哪」和「怎么写」两件：

- **位置**：`n 次后触发` 原本落在设置页「清除缓存条件」行右侧，而「我的」页那颗
  「清除缓存」（`#clearcache`）右侧是空的 —— 那颗按钮只有一个 `<span class="k">`，没有 `.v`。
- **写法**：两处统一成 `已点/阈值`（`7/20`）。「还差几下」要读者自己做一次减法，
  而且和面板里填的数不是同一种量，填过 20 的人回来看到「13」会先愣一下；
  `7/20` 两个数都在，进度一眼可比。

两处不再各算一遍，都从 `App.cacheTally()` 取（阈值 0 时返回空串）：设置页那行回落成
「不自动清理」，「我的」页那颗留空 —— 那里没有「条件」，写「不自动清理」看着像开关状态。

`n >= rule` 的触发点保留（上一版从 `n > rule` 改过来）：填 5 就是点 5 下清，
`7/20` 里的 7 攒到 20 的那一下清空归零。

**实测**（无头 420×760，真前端 + 真存储，`cache_clear_at=20` / `tab_clicks=7`）：
「我的」页 `清除缓存 7/20`、设置页 `清除缓存条件 7/20`，两张截图逐像素一致；
阈值改 0 后「我的」页只剩 `清除缓存`、设置页 `不自动清理`。14 条路由冒烟 `ERRS[0]`（节点 37），
包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.10 / 1003010，APK 1 254 584 字节，SHA-256 `a646837b…10455`，
源码包 7 495 992，SRC_SHA256 `7ce50bc7…704df`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.9（行号列宽度锁在 3 位、多出来的位数缩字号 · 清除缓存条件写「还差几下」）

> 两件小事：源码视图的行号列原来按总行数位数加宽（4 位数字列就宽一格，换个文件
> 列宽还跳）；设置里「清除缓存条件」右侧现在直接写还差几下触发。
> 版本号 1.3.9 / versionCode 1003009。

## 一、行号列宽度自适应，最多按 3 位

原来 `gutterEm(n) = max(3, 位数) + 1.1em` —— 一千行以上的文件列宽会变成 5.1em。
列宽一变，代码正文的起点就跟着挪：同一份代码里换个文件，左边那条竖线就跳一下；
窄屏上 4 位数字的列还要吃掉小半行。

现在列宽固定按 3 位算（4.1em = 3em 数字 + 1.1em 内边距），位数超过 3 位就**缩字号**：

| 行数 | 位数 | `--ln-k` | 数字字号（代码 13px 时） | 列宽 |
| --- | --- | --- | --- | --- |
| ≤ 999 | 3 | 1 | 13px | 53.3px |
| 1000–9999 | 4 | .75 | 9.75px | 53.3px |
| ≥ 10000 | 5–6 | .6 / .5 | 7.8 / 6.5px | 53.3px |

两个容易踩的点：

- `.ln` 的宽度写的是 `4.1em`，而 `em` 是跟着**自己的**字号走的 —— 字号缩了，列也会跟着缩。
  所以宽度要除回去：`width: calc(4.1em / var(--ln-k, 1))`。
- 行高由代码列撑着（`.lc` 字号没变），缩的只是数字，行距不会跟着变（实测三种位数行高都是 21px）。

`--ln-k` 由 `U.lnK(n)` 按位数算，文件页与 Markdown 代码块共用这一个函数
（原来两处各有一份宽度算法，删掉了 `gutterEm`）。

## 二、清除缓存条件右侧写「还差几下」

原来写「已累计 7 次」，阈值藏在面板里；上一版改成 `7/20`，还得自己减一次。
现在直接写 `13 次后触发`（阈值 - 已点）。

顺手把触发点对齐到「点满第 N 下」：原来判的是 `n > rule`，等于填 5 要点第 6 下才清，
于是「还差几次」永远比人想的少一格。改成 `n >= rule` —— 填 5 就是点 5 下清一次。

**实测**（无头 420×760，真前端 + 真存储）：`--ln-k` 依次 1 / .75 / .6 / .5 时列宽都是
53.3px、数字宽都是 23px、行高都是 21px；四位行号截图对齐正常。阈值 5、已点 0 连点六下，
返回 `[false,false,false,false,true,false]`，清完计数归零再进下一轮；设置行 20/7 → `13 次后触发`、
20/19 → `1 次后触发`、阈值 0 → `不自动清理`。14 条路由冒烟 `ERRS[0]`（节点 37），
包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.9 / 1003009，APK 1 254 428 字节，SHA-256 `ce85934f…24f37`，
源码包 7 495 100，SRC_SHA256 `f12115d1…7f396`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.8（源码视图那列黑块归位成玻璃 · 清除缓存条件改成「已点/阈值」）

> 两件小事：一是文件源码视图左边那列行号，深色下是一串近乎全黑的方块；
> 二是设置里「清除缓存条件」右侧只写「已累计 7 次」，看不出离自动清理还差多少。
> 版本号 1.3.8 / versionCode 1003008。

## 一、行号列的黑块

行号列 `.crow .ln` 是 `position: sticky; left: 0` —— 横向滚长行时，代码会从行号
下面穿过去，所以它必须自己有一层底色把字挡住。这层底色原来写的是 `var(--bg)`
（实色画布）：代码面已经是玻璃了，行号列却还是「贴死在画布上的一块板」，
深色下 `--bg` 是 `#1a1a1a`，比代码面暗一大截，一屏里就多出一列黑方块。

改法不是把 `--bg` 换成 `--code-surface`（那样半透明，字会从底下透上来，128 行
那种长行一拖动就是双影），而是**照代码面的合成配方铺**：

```css
.crow .ln {
  background-color: var(--bg);                                        /* 打底 */
  background-image: linear-gradient(var(--code-surface), var(--code-surface));  /* 与代码面同一层玻璃 */
}
```

代码面 = `--code-surface` 压在 `--bg` 上；行号列先铺 `--bg` 再压同一层玻璃，
得到的就是同一个颜色，且不透明 —— 与旁边严丝合缝，字也透不上来。浓度跟着
设置里的全局透明度一起变，没有写死色值。另外补了 `z-index: 1`：行号列在 DOM
里排在代码前面，不加层级时是代码行画在它上面。

Markdown 里的代码块（`.md-rows .crow .ln`）是同一个毛病、同一处改法。

## 二、清除缓存条件右侧改成「已点/阈值」

原来是 `已累计 7 次` —— 阈值在面板里，不点开根本不知道是 20。现在直接写成
`7/20`，一眼就是还剩 13 下；阈值填 0 时仍写「不自动清理」。
i18n 里只被这一行用过的「已累计」「次」两条词条一并删掉。

**实测**（无头 420×760，真前端 + 真存储）：代码视图行号列计算值 `rgb(26,26,26)` 打底
+ 一层 `rgba(62,62,65,.58)`，与 `.code-view` 的合成色一致，横向 `scrollLeft=60`
时行号底下无透字；浅色同样干净。设置行 `清除缓存条件 7/20`（`cache_clear_at=20`、
`tab_clicks=7`），阈值改 0 后为 `不自动清理`。i18n 1484 条无重复键。14 条路由冒烟
`ERRS[0]`（节点 37），包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.8 / 1003008，APK 1 253 860 字节，SHA-256 `b2715d41…4355e`，
源码包 7 493 389，SRC_SHA256 `32c55a6b…09b99`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.7（透明度两端真到端点 · 文件页那枚分支按钮归位）

> 两件事：一是上一版那根滑块只在「40%–180% 倍率」里滑，两头都到不了真端点 ——
> 往左永远还有点白纱，往右到 180% 浅色才勉强实心、深色基本没变化。现在改成
> **0–100% 的真透明度**：0% 三个面全部实心（完全不透明），100% 只剩底图（完全透明）。
> 二是文件详情页右上角那枚「切分支」和目录页面包屑里那枚，图标位置对不上。
> 版本号 1.3.7 / versionCode 1003007。

## 一、「切分支」在两处不是一个位置

`refBtnHtml()` 被两处复用：目录页的面包屑、文件详情页的 `.code-meta`。上一版把三颗
小按钮统成 `.bc-btn` 时，样式写成了 `.breadcrumb .bc-btn` —— 作用域卡在面包屑下面，
文件页那枚根本拿不到内边距、圆角和 gap，退化成浏览器原生按钮。

| | 改前（文件页那枚） | 改前（面包屑那枚） | 改后（两处一致） |
| --- | --- | --- | --- |
| 内边距 | 6px（原生） | 8px | 8px |
| gap | normal | 4px | 4px |
| 底色 | `rgb(239,239,239)` 原生灰块 | `rgba(255,255,255,.11)` | `rgba(69,69,72,.58)` / 浅色白纱 |
| 尺寸 | 44×48 | 82×26 | 82×24 |
| 图标距左边/上边 | 8 / 3 | 9 / 7 | 9 / 5 |

改法：`.bc-btn` 去掉 `.breadcrumb` 作用域，把原来写在 `.breadcrumb button` 上的
`font-size`、`white-space` 一并搬进来（文件页那处也需要）；那条通用规则改成
`button:not(.bc-btn)`，否则它会把 `.bc-btn` 的底色和内边距盖掉。

## 二、透明度改成真端点（0%–100%）

上一版存的是**倍率**（1 = 当时的默认）：浅色基准 .58、深色 .06，乘同一个倍率。
倍率的问题在尽头 —— 浅色要 1.72 倍才实心，深色要 16.7 倍（白纱到 1 就是纯白，深色下
白字全废），永远到不了「完全不透明」，而往左到 0.4 倍还剩一层薄纱，也到不了「完全透明」。

现在改成**一个 0–1 的浓度 `--surface-d`**，滑块直接写它，两个端点都是真端点：

| | 浅色 | 深色 |
| --- | --- | --- |
| 面 | `rgba(255,255,255, --surface-d)` | `rgba(50,50,52, --surface-d)` |
| 正文面 | `rgba(255,255,255, calc(--surface-d * 1.517))` | `rgba(62,62,65, --surface-d)` |
| 槽 | `rgba(255,255,255, calc(--surface-d * 1.310))` | `rgba(69,69,72, --surface-d)` |
| 0%（实心） | 全白 | `#323234` / `#3e3e41` / `#454548` |
| 100%（全透） | 全透 | 全透 |

两处要点：

- **浅色仍然靠浓度分层**（一种白纱，槽更厚），但改成**按基准比例放大**而不是加固定值 ——
  加 .18 的话浓度拉到 0 时槽还剩一层 .18 的白，就不是「完全透明」了。
- **深色换成「同一浓度、三个色阶」**：白纱压在深画布上只到 .06，再往上整屏发灰，
  所以深色不能靠加白到实心。选 50/62/69 三个色阶，浓度 .58 时的合成值与上一版
  `white@.06/.09/.11` 逐像素一致（`26 + (50-26)*.58 = 39.9` 等），默认观感没动；
  浓度推到 1 就是三档实心深色面，深色下也是正常深色，不会变成一片白。

设置行显示的是**透明度**（越大越透），默认 42%（= 白纱 58%，与上一版默认逐像素一致）。
老存档里那个 `surface_k` 会换算一次写成 `surface_t`，然后把旧键抹掉。

**实测**（无头 420×760，真前端 + 真存储）：默认 `--surface-d=0.58`、行内 `42%`；
滑块拖到 0 → `--surface-d=1`、浅色 `.set-group` 计算值 `rgb(255,255,255)`、深色 `rgb(50,50,52)`；
拖到 100 → `--surface-d=0`、`rgba(...,0)`；`取消` 退回 `0.58`；保存 70% →
`surface_t=0.7`、`surface_k=null`（已被抹掉）、`--surface-d=0.3`、行内 `70%`。
深色同流程。14 条路由冒烟 `ERRS[0]`（节点 37），包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.7 / 1003007，APK 1 253 536 字节，SHA-256 `fecff841…ca1896`，
源码包 7 491 919，SRC_SHA256 `d46a7afc…03e7`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.6（仓库页那三颗面包屑按钮跟上透明度 · 设置页新增「全局透明度」）

> 上一版把克隆面板里的黑块清了，用户重贴截图：`+`（新建文件）、上传、`main ⌄`（切分支）
> 这三颗**在克隆面板上方**的按钮还是黑的。定位下来不是「透明度没同步」——这三颗按钮在
> `page-repo.js` 里**带内联 `background: var(--bg)`**，`--bg` 是实色画布，前几轮统一透明度的
> 选择器一个都没盖到它身上；同一个坑里还躺着 4 处 JS 内联实色，一并清了。
> 同时把「调多少」这件事交给用户：设置页新增**全局透明度**。
> 版本号 1.3.6 / versionCode 1003006。

| 位置 | 改动 |
| --- | --- |
| `+` / 上传 / 分支按钮 | 新增 `.breadcrumb .bc-btn`（`--field` 面 + `--border-muted` 描边，`.alt` 用 accent 描边表示「不是默认分支」）；`#nfbtn`/`#upbtn` 改成 `class="bc-btn"` 并**删掉内联 `background: var(--bg)`**，`#refbtn` 同改；原来单独那条 `#refbtn.alt` 规则删掉（改由 `.bc-btn.alt` 统管） |
| 详情页登录卡 | `.lg2-wrap` 的 `background: var(--bg)`（写在 JS 字符串里）→ `var(--surface)` |
| 首页两处 `mono tiny` | 内联 `var(--canvas)` → `var(--field)` |
| 仓库页就地编辑框 | 内联 `var(--bg)` → `var(--code-surface)` |
| 个人页头像占位圆 | 内联 `var(--canvas)` → `var(--chip-bg)` |
| 透明度令牌 | 新增 `--surface-k`（倍率，默认 1）；`--surface-a` 由定值改成 `calc(.58 * var(--surface-k))`（深色 `calc(.06 * …)`）。`--field` / `--code-surface` 本来就是「面 + .18 / + .30」，会自动跟随 |
| 设置页 | 「主题外观」下面新增一行「全局透明度」，右侧显示当前百分比；点开是滑块面板（40%–180%） |
| 面板行为 | 拖动即时改根节点变量 —— 弹层自己也是「面」，拖的时候先变给用户看；`取消` 把倍率退回原值，`保存` 写 `surface_k` 并重画设置页（右侧百分比是渲染时算的，不重画会停在旧值） |
| 面板文案 | 正文原来还写了一遍 `<label>全局透明度</label>`，与面板标题重复成两行同样的字，去掉 label 只留滑块与两句说明 |

**实测**（无头 420×760，真前端 + 真存储）：设置行序列 `主题外观 浅色 / 全局透明度 100% / 设背景图 默认 / …`，
每行左侧图标都有 svg（无空白）；面板正文 `全局透明度 | 100% | 拖动即时预览… | 100% 为默认… | 取消 | 保存`；
拖到 120% → 根节点 `--surface-k` 为 `1.2`、`.sheet` 计算值 `rgba(255,255,255,0.694)`；`取消` 回到 `1`；
再设 130% 保存 → `Store.get('surface_k') = 1.3`、设置行右侧变 `130%`、`--surface-a` 为 `calc(.58 * 1.3)`。
深色同流程截图正常。14 条路由冒烟 `ERRS=[]`，包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.6 / 1003006，APK 1 252 596 字节，SHA-256 `8fe8fb66…a73a1`，
源码包 7 489 281，SRC_SHA256 `d9d8187d…891ef`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.5（补掉最后一批实色面：克隆面板 / 分段控件 / 选择栏 / 骨架屏）

> 1.3.4 把大面收进了 `--surface` 一族，但还有一批控件写的是 `--btn-bg` / `--tabbar-bg` /
> `--code-bg` 这类实色令牌 —— 浅色下是 #f3f3f4（看着还行），深色下是 **#2a2a2a 与纯黑 #000**，
> 压在白纱面上就成了你截图里那几块「没同步」的黑块（实测克隆面板卡片 rgb 80、里面的
> 分段控件与地址框 rgb 42，卡片是透的，控件是死的）。
> 版本号 1.3.5 / versionCode 1003005。

| 位置 | 改动 |
| --- | --- |
| 克隆面板 | `.clone-seg button` 由实色 `--btn-bg` 改透明（面由分段槽提供）；`.clone-row .input` 删掉自己那层实色，面交给 `.input` 的 `--field` |
| 分段控件 `.tabs.pair` | `--btn-bg` → `--field`（代码/Actions/发布 那一排的槽） |
| 选择模式底栏 `.sel-bar` | `--tabbar-bg`（深色下纯黑 #000）→ `--surface`；`.sel-btn` → `--field` |
| 上传附件行 `.upload-item` | `--btn-bg` → `--field` |
| markdown 代码块 `.md pre` | `--code-bg` → `--code-surface` |
| 确认框按钮 | `--btn-bg` → `--glass-btn`（与其它玻璃按钮同一套） |
| 进度条轨道 / 密码眼睛按钮的按压态 / 单选圆点 | `--btn-bg` → `--chip-bg` |
| 弹层标题条 | 删掉自己那层 `background: var(--canvas)`，面交给 `.sheet` |
| 骨架屏 `--skeleton` | `#e5e5ea` / `#2c2c2e` → `rgba(0,0,0,.07)` / `rgba(255,255,255,.09)` |
| 死令牌 | `--code-bg`、`--tabbar-bg` 改完后已无人引用，连同声明一起删掉 |

**实测**（无头 420×560，真实 `app.css`，按仓库页克隆面板的真实结构搭的样张）：
深色下 `.card` 计算值 `rgba(255,255,255,0.06)`、`.clone-seg button` 与 `.clone-row .input` 均为
`rgba(255,255,255,0.11)` —— 灰色不再是死黑，卡片的纱从控件底下透得上来。
14 条路由冒烟 `ERRS=[]`，包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.5 / 1003005，APK 1 250 580 字节，SHA-256 `677135a2…08492`，
源码包 7 485 807，SRC_SHA256 `32e939ef…c72b5`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.4（统一透明度：卡片 / 列表 / 输入框 / 目录 / 弹层全走一档白纱）

> 上一版只把顶栏和横条做透了，卡片、列表、设置组、目录行、输入框、弹层还是实色
> `var(--bg)` —— 一屏里两种材质并存。这一版把这些面的**取值来源全部换成一组令牌**，
> 位置不同只差「压在第几层」，不再有「有些地方透、有些地方是白板」。
> 版本号 1.3.4 / versionCode 1003004。

| 位置 | 改动 |
| --- | --- |
| 令牌 | 新增 `--surface`（面，浅 `.58` / 深 `.06` 白纱）、`--field`（面上的槽，面 `+.18` / `+.05`）、`--code-surface`（正文面，面 `+.30` / `+.03`）。全部由 `--surface-a` 一条推导，调全应用透明度只改这一条 |
| 横条 / 顶栏 | 从各自的 `--material-veil` 改成 `var(--surface)`；页签栏那条「补 +.06」的特例删掉 —— 浓度已经统一，不需要单独加厚 |
| 卡片 / 列表 / 设置组 / 个人页头 | 最后一层原写 `background: var(--bg)` + `backdrop-filter: none`（把前面做好的玻璃整块盖回实色），改回 `var(--surface)`；模糊仍关（滚动列表每帧重算位移贴图是纯掉帧，画布本身是软渐变） |
| 弹层 | `background: var(--canvas)` → `var(--surface)`，真正接上前面的折射层；模糊单独给到 12px（见下） |
| 目录行 / 详情页头 / 登录卡 / diff 文件 / `.opt` 选项行 | 全部改吃 `--surface`；选项行改透明（面在 `.sheet` 那一层，行再铺一层就把面盖掉） |
| 输入框 / 分段滑块 / 内联代码 / 表格头 / 附件链接 / 删除确认块 | 改吃 `--field`：比面厚一档，否则和卡片同色，只剩一条描边看得出是框 |
| 代码 / 编辑器 | `.code-wrap`、`.code-lines`、`.code-view`、`.md-code`、`.editor` 改吃 `--code-surface`（最厚的一档，要读字）；行号槽仍用实色 `--bg`，横向滚动时代码不会从数字底下透上来 |
| 底栏 | `--nav-surface` 原来的两处 `.30`/`.46` 覆写改成 `var(--surface)`，根上那两条死值删掉 |
| 弹层模糊 | 3px（`--material-blur-liquid`）→ 12px。3px 是给横条的（底下过的只是列表行），弹层底下是**另一整页可读的文字**，3px 只能糊成鬼影，背景那几句仍然读得出来 |
| 翻译浮钮 | `background: var(--bg)` → `var(--field)` |

**实测**（无头 420×760，真实前端 + 真实 `app.css`）：
设置页 `.set-group` 计算值 `rgba(255,255,255,0.58)`（深色 `rgba(255,255,255,0.06)`），
底栏同值；清除缓存条件面板 `.sheet` 同为 `.58`、面板里的 `.input` 为 `.76`（面上的槽更厚）；
弹层后面那页只余一片色雾，面板文字干净。仓库页样张里顶部区、路径条、目录行现在是同一层纱。
14 条路由冒烟 `ERRS=[]`，包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.4 / 1003004，APK 1 250 500 字节，SHA-256 `c3e90837…bcbd0`，
源码包 7 484 949，SRC_SHA256 `4cce7bdc…772883`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.3（全局透明一档 / 仓库页顶栏与路径条玻璃化）

> 这一版只动材质，没有功能改动。上一版之后你提的是「增加全局透明度，使仓库页顶部区域
> 和显示文件路径那一栏框架更透明」—— 一屏里最「不透明」的两块正是它们俩：
> 仓库页头 `.repo-head` 是实色 `var(--bg)`，路径条 `.breadcrumb` 是实色 `var(--canvas)`，
> 别的横条都在做磨砂，只有这两块是贴死在画布上的白板。
> 版本号 1.3.3 / versionCode 1003003。

| 位置 | 改动 |
| --- | --- |
| 令牌 `--material-veil` | 横条 / 卡片 / 弹层 / 顶栏共用的那层白纱：浅色 `.28 → .20`、深色 `.32 → .24`。所有吃这个令牌的面一起变薄，不用逐处调 |
| 横条材质合并成一处 | `.tabs`、`.code-tools`、`.file-bar`、`.code-meta` 原来各自把同一套「白纱 + 四行 `backdrop-filter`」抄了一遍（4 份重复），现在连同新增的 `.repo-head`、`.breadcrumb` 合成一块共用规则；深色面也只有一处 |
| 仓库页顶部 `.repo-head` | 删掉 `background: var(--bg)`，改吃横条材质（浅 `rgba(255,255,255,.20)` / 深 `rgba(28,28,30,.34)`）；框线由 `--border` 降为 `--border-muted`，画布的颜色从名字、描述、星数底下透出来 |
| 文件路径条 `.breadcrumb` | 删掉 `background: var(--canvas)`，同样改吃横条材质 —— 它不再是一块横切过去的白板，与自己上下两块连成一片 |
| 吸顶页签栏 `.tabs` | 这一组里唯一**吸顶**的一条（列表真的从它下面滚过去），所以单独补一点浓度：`calc(var(--material-veil) + .06)`（浅 .26 / 深 .40，仍在改造前的 .28 附近）。透明要透明在底下没东西可透的地方 |
| 顺手清死声明 | `#appbar` 前半那份写的 `background: var(--header-bg)` + `saturate(180%) blur(20px)` 早被后半「改成浮层」那份整段覆盖，只剩 `border-bottom` 生效 —— 压成一行 `border-bottom` 并注明底色在后半；`--header-bg` 至此只给危险徽标的外圈 `box-shadow` 用 |
| 老 WebView 兜底 | `html[data-glass-support="0"]`（不支持 `backdrop-filter` 的机器）原来没兜横条，这六条会变全透明 —— 现在给它们实色 `var(--bg)` 并关掉滤镜 |

**实测**（无头 420×520 + 真实 `app.css`，同结构样张对比改前/改后）：
改前 `.repo-head`、`.breadcrumb` 计算值都是 `rgb(255,255,255)`（实白），`.tabs`、`#appbar` 是 `rgba(255,255,255,0.28)`、`backdrop-filter` 在样张里为空；
改后 `.repo-head` / `.breadcrumb` / `#appbar` 都是 `rgba(255,255,255,0.2)`（深色 `rgba(28,28,30,0.34)`），
`.tabs` 为 `.26`（深 `.40`），实际生效的滤镜是 `url("#lens") saturate(1.4) blur(3px)`。
截图里仓库页头与路径条已经透出画布的淡紫/淡蓝渐层，与下方实白文件行拉开层次；深色下这两块比画布略亮一层。
包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.3 / 1003003，APK 1 250 032 字节，SHA-256 `c8c3de9f…02e85`，
源码包 7 483 178，SRC_SHA256 `5fe3b0c8…360495`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.2（首页通知入口 / 复制此版本地址 / 清除缓存条件）

> 这一版从 **v1.3.1 基线**重新开始：1.3.3–1.3.20 那串改动按你的要求整体回滚掉了
> （工作树回到 `e2e6c27`，本地分支干净），下面三件事是回到基线后新做的。
> 版本号 1.3.2 / versionCode 1003002。

| 位置 | 改动 |
| --- | --- |
| 首页六格快捷入口 | 第六格「我的组织」换成「我的通知」（`/notifications`，铃铛图标）。组织列表在「我的」页的「组织」标签里本来就有，通知反而没有首页入口 |
| 发布菜单 `relMenu` | 头四项之外加一条「复制此版本发布页地址」。这张表是**列表长按 + 详情页右上角 ⋮ 共用**的，加一处两边都有；复制的是这个版本自己的 `html_url`，拿不到（草稿）才按 `releases/tag/<tag>` 拼 |
| 设置页 | 「检测通知周期」下面加一行「清除缓存条件」：点开是只有一项的面板（和检测通知周期同一副骨架）—— 标题「点击底部导航栏次数（循环累计）」、数字输入框、下面一句「填 0 表示不自动清理」 |
| 计数规则 | 只数「点底栏」这一下（拖动吸附不算）。计数存在设置里，翻页、关应用都不清零；**攒过**填的数就调一次 `clearAllData()`（只清缓存目录与内存/页面缓存，登录与全部设置不动），清完归零进入下一轮。**改阈值不清已累计次数**：计数是「点了多少下」的事实，改条件不动它 |
| 设置页右侧 | 条件为 0 写「不自动清理」；非 0 写「已累计 N 次」—— N 是这一轮已经点了多少下，阈值在面板里看 |
| 滚回的同时 | `app.css` / `app.js` 里 1.3.14–1.3.20 那批「弹层几何 + 键盘感知」改动一并回到 1.3.1 的原样（这一版不再碰编辑面板） |

**实测**（无头 520×900，真实前端 + 本地存储）：设置页那行渲染成「清除缓存条件　已累计 7 次」；
点开面板正文「清除缓存条件 / 点击底部导航栏次数（循环累计） / 填 0 表示不自动清理 / 取消 保存」，
输入框预填当前值 20；保存后 `cache_clear_at=20`、已累计仍是 7（改阈值不清计数）、右侧仍「已累计 7 次」；
把阈值从 20 改成 3，计数还是 7，下一次点底栏才清并归 0。
阈值 3 时连点四下：计数 `1 2 3`，第四下归 0 并真的调到了 `clearAllData`；阈值 0 时怎么点都不计。
发布菜单实测「查看仓库 / 查看最新发布页 / 复制最新发布页地址 / **复制此版本发布页地址**」四项，
点它复制到 `https://github.com/o/r/releases/tag/v1.2.0`（无 `html_url` 时兜底拼同一个地址），
toast「已复制此版本发布页地址」。14 条路由冒烟 `ERRS=[]`，包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.3.2 / 1003002，APK 1 249 044 字节，SHA-256 `c1c0fa47…d2c489`，
源码包 7 480 820，SRC_SHA256 `01fdd359…7e11f95`，签名证书未换可直接覆盖安装。

---

# GitLite v1.3.1（撤掉全部内置通道，功能一条没少）

> 以前出厂带两条第三方免费代理（云析通道、加速 4）。它们不归我们管：随时限速、
> 挂掉、或回一个 HTML 错误页，用户看到的就是下载变慢或失败；也不该替用户决定
> 「把流量交给谁」。这一版把内置清空，默认直连 GitHub。要加速的人仍然可以在
> 「下载通道管理 → 新增通道」里自己加，加完立刻参与候选链与测速换道。
> 版本号 1.3.1 / versionCode 1003001。

| 位置 | 改动 |
| --- | --- |
| `DownloadChannels.BUILTINS` | 两条内置通道清空为 `{}`；`candidates()` 的直连仍排第一位，空清单＝只走直连 |
| `DownloadChannels.setList` | 注释写明：null / 空 落到出厂清单，而出厂清单现在是空的 |
| `DownloadChannels.channelLabel` | 只有内置清单能查名字，随清单清空一起删（无引用） |
| `JsBridge.channelRemove` | **不再拦最后一条**：内置已清空，「一条都没有、只走直连」是正常状态 |
| `JsBridge.channelReset` | 删除。它做的是「恢复到出厂清单」，而出厂清单已经空了，按钮点下去只会把用户自己加的几条清光 |
| `ensureChannelsLoaded` | 不变：`builtin=1` 的旧存档条目按出厂清单校验（`builtinLabelOf` 恒返回 null）→ 升级后那两条自动消失，用户自建的条目一条不动 |
| 通道管理面板 | 去掉「恢复默认」按钮与那句「内置通道删掉后也能恢复默认找回来」；清单为空时给一句空态说明；行内「内置」标签一并去掉（没有内置条目可标） |
| 下载管理页说明 | 「公开资源走加速通道」→「公开资源会按你添加的通道依次尝试，太慢或失败自动换下一条；没加通道就走直连」 |

**实测**（500×1084 无头，深色）：`channelsJson` 返回空表时，面板标题「下载通道管理」，正文是空态句，按钮只有「新增通道」「下载设置」，测速行在，行数 0（只剩测速那一行）；下载管理页说明已是新文案；九条路由冒烟全 `ERRS[0]`；包内前端 31 文件 0 问题；`gradle assembleRelease` 通过（Java 侧改动编译无错）。

包信息：`com.githublite.app` 1.3.1 / 1003001，APK 1 247 352 字节，SHA-256 `3e8cd17e…2aff65d`，源码包 7 478 183，SRC_SHA256 `b61597a1…9ae71e1`。

---

# GitLite v1.3.0（界面材质收官）

> 一个版本号的跳跃，不是一个功能的跳跃：1.2.x 这两百多版里，界面一直是边做功能边补，
> 材质散在十几处各写一遍。到 1.2.137 为止，顶栏、底栏、页签栏已经是同一套玻璃，
> 卡片 / 按钮 / 列表 / 浮层也收进了同一份令牌，深浅两色共用。攒到这一步，
> 才配得上 1.3.0 这个号。
> 版本号 1.3.0 / versionCode 1003000。

| 位置 | 改动 |
| --- | --- |
| `version.lock` / `app/build.gradle` / `README.md` | 版本号 1.2.137 → 1.3.0，versionCode 1002137 → 1003000（1×10⁶ + 3×10³ + 0） |
| 代码 | **无功能改动**：本版只改版本号与文档，包内前端 31 个文件与 1.2.137 逐字节一致，SRC_SHA256 同为 `685d9754…0d5a5f` |

这一版之前的材质统一，落在四处：

| 位置 | 现在的样子 |
| --- | --- |
| 顶栏 / 底栏 / 页签栏 | 半透明面 + `backdrop-filter`（含 `url(#lens)` 折射）+ 噪点；内容从下面滚过会真的透出来 |
| 浮层 | 三档：选项菜单（底部弹层、顶部把手、行 52 高）、确认框（居中 360 宽、胶囊按钮平分）、全高面板（编辑器 / 详情）；高度一律随内容 |
| 列表 | 分组卡片圆角 20、行内边距 20、分隔线用 `--border` 并取消半像素缩放 |
| 配色 | 一套 Miuix / HyperOS 令牌，深浅两色同一份角色定义；按钮与列表分隔线用实色而非半透明叠色 |

**实测**：`aapt dump badging` 得 `versionCode='1003000' versionName='1.3.0'`；`apksigner` 证书 SHA-256 与前版一致（`d824a1d4…81dd88`），可直接覆盖安装；包内前端 31 文件 0 问题；`SRC_SHA256` 与 1.2.137 相同 —— 只改版本号，前端一个字节没动。

包信息：`com.githublite.app` 1.3.0 / 1003000，APK 1 247 584 字节，SHA-256 `f586b74f…0cdb2`，源码包 7 477 216，SRC_SHA256 `685d9754…0d5a5f`。

---

# GitLite v1.2.137（页签栏换成玻璃，跟顶栏底栏同一套材质）

> 仓库页那一栏「代码 / Actions / 发布 / 更多」以前是 `--bg` 实心面 + 一条 1px 底边线，
> 深色下就是一块贴死的板。现在它和顶栏、底栏用同一套材质：半透明面 + 磨砂 + 折射，
> 页面滚动时内容从它下面穿过去会真的透出来。用户页的「概览 / 仓库 / Star / …」同属
> `.tabs`，一并统一。版本号 1.2.137 / versionCode 1002137。

| 位置 | 改动 |
| --- | --- |
| `css/app.css` · `.tabs` | `background: var(--bg)` → `rgba(255,255,255,var(--material-veil))`；`border-bottom` 去掉；补上 `#appbar` 那四行 `backdrop-filter`（前两行给不认 `url()` 的 WebView 兜底，后两行才是 `url(#lens)` 折射；标准属性写在 `-webkit-` 前面） |
| `css/app.css` · 深色 | 新增 `html[data-theme="dark"] .tabs`：`rgba(28,28,30, calc(--material-veil + .10))`，alpha 与顶栏对齐 |
| `css/app.css` · `.tabs.pair` | 分段控件（仓库 / Gist 切换）本来就是一块实心浅槽，显式 `backdrop-filter: none` 省一层合成 |

**实测**（500×1084 无头，深浅两色）：`#rtabs` 计算样式 `background = rgba(28,28,30,0.42)`、`border-bottom-width = 0px`、`backdrop-filter = url("#lens") saturate(1.4) blur(3px)`；往 `#view` 追加 14 行填充内容后滚 260px，吸顶的页签栏下方能看见「HTTPS / SSH / 下载 ZIP」与克隆地址卡片透出来并被模糊；页签栏贴顶位置 `y=78`（顶栏下沿），橙线下划线与标题未受影响；用户页 `.tabs` 同观感；九条路由冒烟全 `ERRS[0]`；包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.2.137 / 1002137，APK 1 247 588 字节，SHA-256 `5634e000…fba21c8`，源码包 7 476 440，SRC_SHA256 `685d9754…0d5a5f`。

---

# GitLite v1.2.136（删除下载记录改成列表，右上角补 ✕）

> 「删除下载记录」不再是一张居中的两按钮小卡片，改成和其它选项一样的底部列表：
> 两行各说一件事 —— 只删记录（文件留在下载目录）、记录和文件一起删（标红）。
> 说明文案整段撤掉，行文字自己就把后果说清了。列表选择面板的 ✕ 同时补实：
> 以前它虽然渲染了，却用最淡的一档灰色，深色下几乎看不见。
> 版本号 1.2.136 / versionCode 1002136。

| 位置 | 改动 |
| --- | --- |
| `js/page-downloads.js` · `delHistory` | 从 `variant:'dialog'` + `sheetFoot` 改成 `UI.menu` 两行：`file`「只删记录，文件留在下载目录」、`trash`「记录和文件一起删」（`danger`）；`.then` 里按 key 发 `purgeFile:false / true`，点 ✕ 或遮罩则一条都不发 |
| `js/ui.js` · `menu` | 菜单项新认 `danger` 字段，整行加 `danger` 类（图标与文字都吃 `currentColor`） |
| `css/app.css` · `.sheet.menu .sheet-head .icon-btn` | 颜色从 `--fg-subtle` 换成 `--fg-muted`，尺寸 40 收到 36 并垂直居中（`top:50% / margin-top:-18px`），深色下能看清 |
| `css/app.css` · 新增 | `.sheet.menu .opt.danger` 用 `--btn-danger-fg` |
| `js/i18n-strings.js` | 新增「只删记录，文件留在下载目录」「记录和文件一起删」 |

**实测**（500×1084 无头，深浅两色）：面板 `cls="sheet menu"`、`484x161`，两行，第二行带 `danger`，无脚部按钮，✕ `36x36 @444,842`（面板顶 828）、标题仍居中；点第 1 行发 `{"action":"delete",…,"purgeFile":false}`、点第 2 行发 `"purgeFile":true`、点遮罩 `acts=[]`；八条路由冒烟全 `ERRS[0]`；包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.2.136 / 1002136，APK 1 247 184 字节，SHA-256 `61567688…c6fd66`，源码包 7 475 165，SRC_SHA256 `d4e5e565…028e04eb`。

---

# GitLite v1.2.135（列表选择面板补 ✕，删除记录只剩两个按钮）

> 上一版把底部列表的 ✕ 去掉之后，选项多、列表滚到一半时想退出去只能点遮罩。
> 这一版在列表选择面板的标题行右上角补回 ✕；「删除下载记录」改成居中小卡片，
> 左边按钮从「取消」改名为「删除记录」，正文说明撤掉。
> 版本号 1.2.135 / versionCode 1002135。

| 位置 | 改动 |
| --- | --- |
| `css/app.css` · `.sheet.menu .sheet-head` | 去掉「隐藏 ✕」那条规则，✕ 绝对定位在标题行右上角（`right:8px`）；左右留白对称 56px，标题仍按中线居中，长标题在 ✕ 前面折行 |
| `js/page-downloads.js` · `delHistory` | 改走 `variant:'dialog'` 居中小卡片；`sheetFoot({ cancel: '删除记录', ok: '删除文件', danger: 1 })`；正文说明整段删掉 |
| `js/i18n-strings.js` | 新增「删除记录」；删掉两条正文键（`把「{name}」的文件和记录一起删掉？…`）与一条重复的「删除文件」 |

**实测**（500×1084 无头，深浅两色）：菜单 `484x221`、四行单选 `484x265`，高度与补 ✕ 之前一致；✕ 落在标题行右上（`right:8px`），标题仍居中；删除面板 `360x148` 居中，正文只剩标题一行，按钮为「删除记录 / 删除文件」，无 ✕。点「删除记录」发 `purgeFile:false`、点「删除文件」发 `purgeFile:true`、点遮罩一条都不发。九条路由冒烟全 `ERRS[0]`；i18n 1471 键无重复；包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.2.135 / 1002135，APK 1 247 324 字节，SHA-256 `bc6e5d1a…4390e1`，源码包 7 474 554，SRC_SHA256 `1f3ade92…d5afec`。

---

# GitLite v1.2.134（浮层与列表按功能分三档，高度随内容）

> 参考 Miuix（HyperOS 的 Flutter 组件库），把全应用的浮层收成三档：选项菜单（底部）、
> 确认框（居中）、全高面板；高度一律随内容，不再一律占九成屏。列表面与行距同一套。
> 版本号 1.2.134 / versionCode 1002134。

| 位置 | 改动 |
| --- | --- |
| `css/app.css` · `.sheet` | `height: calc(--vvh * 0.9)` 改成 `height: auto` + `max-height`；`.sheet-body` 的 `flex:1`（basis 0）改 `flex:1 1 auto` + `min-height:0`，否则 auto 高度下 body 会塌成 0 |
| `js/ui.js` · `sheet()` | 新增 `variant`：`menu`（底部菜单）与 `dialog`（居中确认框）；dialog 不渲染标题条，标题改由 `.dlg-title` 放在正文上方 |
| `js/ui.js` · `menu` / `choose` | body 包一层 `.menu-list` 并走 `menu` 变体 |
| `js/ui.js` · `confirm` | 走 `dialog` 变体：居中 360 宽小卡片、按钮胶囊平分 |
| `css/app.css` · 新增段 | 三档共用面（`--canvas` + 28 圆角 + 浮影）；菜单把手（`::before`，须把噪点层那套 `inset/opacity/background-image` 翻回来）；菜单行 52 高 + 20px 内缩 1px 分隔线；确认框按钮胶囊；列表行内边距 20、卡片圆角 20、分隔线改用 `--border` |

**实测**（500×1084 无头，深浅两色）：菜单三项 `sheet=484x221`、四行单选 `484x265`（原来恒占 90% 屏高），确认框 `340x192` 居中、按钮平分；选择面板 30 行撑到上限、列表内部滚、搜索框与切换条仍钉住；全高面板的正文底部留白仍带安全区；八条路由冒烟全 `ERRS[0]`；包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.2.134 / 1002134，APK 1 247 252 字节，SHA-256 `3b2c74e3…cef529`，源码包 7 473 971，SRC_SHA256 `27a9207a…b7d87aee`。

---

# GitLite v1.2.133（删除下载记录的面板改成三态）

> 下载管理 → 历史记录里点垃圾桶，确认框现在有三个出口：「删除文件」连文件一起删；
> 「取消」只清掉这条记录、文件留在下载目录；右上角 ✕ 什么都不做。
> 版本号 1.2.133 / versionCode 1002133。

| 位置 | 改动 |
| --- | --- |
| `js/page-downloads.js` · `delHistory` | 新增：不再用 `UI.confirm`（它只有 true / false 两态，✕ 和「取消」走同一条路）。自己画面板，`[data-yes]` = 删除文件、`[data-no]` = 只删记录，✕ 与遮罩走 `onClose` 不动任何东西。正文补一句「只删记录请点取消，文件会留在下载目录」 |
| `js/page-downloads.js` · `bindHistory` | `[data-del]` 的点击交给 `delHistory`，原来那段 `UI.confirm(...).then(...)` 删掉 |
| `Java · JsBridge.downloadAction` | `delete` 分支认新字段 `purgeFile`（默认 `true`）：`false` 时跳过 `deleteByUri` / `deleteDownloadedFile`，只 `removeHistoryLocked`，Toast 改「记录已删除，文件还在下载目录」 |
| `js/i18n-strings.js` | 新增两条：「把「{name}」的文件和记录一起删掉？只删记录请点取消，文件会留在下载目录。」「删除文件」 |

**实测**（500×1084 无头，深浅两色）：面板标题「删除下载记录」、正文两行、脚部「取消 / 删除文件」（删除为危险色）、右上角有 ✕；点「取消」发出 `{"action":"delete",…,"purgeFile":false}`；点 ✕ 一条 `downloadAction` 都没发；点「删除文件」发出 `"purgeFile":true`。`ERRS[0]`，包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.2.133 / 1002133，APK 1 245 092 字节，SHA-256 `d704f722…3090c`，源码包 7 470 795，SRC_SHA256 `3d9f4687…2f9785`。

---

# GitLite v1.2.132（选择面板行尾改成「数字 + 图标」）

> 首页「快捷列表 → 选择」那张表，行尾的星标 / 文件图标从数字左边挪到最右边：
> 图标列从此站同一条竖线，星数位数再多也往左长、不再把图标顶得左右跑。
> 版本号 1.2.132 / versionCode 1002132。

| 位置 | 改动 |
| --- | --- |
| `js/page-home.js` · `sideOf` | 右侧一列改成「数字 + 图标」：先 `opt-pk-num` 后 `opt-pk-ico`，仓库行是「星数 ☆」、Gist 行是「文件数 · 时间 🗎」 |
| `css/app.css` · `.opt-pk-num` | 去掉 `min-width: 3em` 与 `text-align: right`（图标已经贴住行尾，数字右端本来就挨着图标），只留 `tabular-nums` 与 `nowrap`；`.opt-pk-num-gist` 随之删除 |

**实测**（500×1084 无头，深浅两色）：普通行 `num=430..444`、`ico=448..460`，图标恒贴行尾；把首行星数改成 `124,000` 后 `num=400..444`、`ico=448..460` —— 数字往左长，图标不动，整列纵向对齐。仓库档 30 行、Gist 档 1 行（标题「演示用 Gist」+ Gist 标签），`ERRS[0]`，包内前端 31 文件 0 问题。

包信息：`com.githublite.app` 1.2.132 / 1002132，APK 1 244 468 字节，SHA-256 `ec425f9e…6970e83`，源码包 7 469 321，SRC_SHA256 `d4641b7c…03f335`。

---

# GitLite v1.2.131（选择面板的 Gist 也按描述认，启动页面板撤掉输入框）

> 两件事：① 首页「选择」面板里的 Gist 条目跟「我的 Gist」统一口径 —— 标题用描述，
> 不再拿第一个文件名当标题；② 设置里「启动页」的单选面板撤掉筛选框，只留四项。
> 版本号 1.2.131 / versionCode 1002131。

| 位置 | 改动 |
| --- | --- |
| 首页「选择」面板 | `titleOf` 里 Gist 的标题从「第一个文件名 + Gist 标签」改成「**描述** + Gist 标签」，没写描述的退回第一个文件名，再没有才「无描述」；右侧仍是「文件数 · 更新时间」，`data-q` 不变（描述 + 全部文件名，按文件名照样筛得到）。仓库条目仍是全名，不动 |
| 首页「快捷列表」 | 走同一个 `gistRow`，v1.2.130 已经跟着改了（快照里本来就存着描述），这次实测确认：标题「演示用 Gist」、无第二行灰字 |
| `UI.choose` | 删掉第 6 个参数 `opt.search` 与它那一整段实现（筛选框 / `#chtip` / 逐行 `display` / 分隔线收起），恢复成三个参数。启动页是唯一调用方，面板本就只有四项，多一个输入框反而多一步 |
| 设置 · 启动页 | 调用处去掉 `{ search: true }` |
| 顺带 | `choose` 生成的选项行不再带 `data-q`（只给筛选用的属性）；README 里「启动页（面板带筛选框）」改回「启动页」，并补一行「首页 → 选择」面板与 Gist 标题口径 |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 启动页面板 | `q=false`（没有 `#chq`）、四行 `home,explore,search,profile`、选项行 `data-q=null` |
| 选择面板 · Gist 档 | `opts=31`（30 仓库 + 1 Gist）；Gist 行标题「演示用 Gist Gist」（描述 + 标签）、`data-q="演示用 gist a.py b.md"`；仓库行仍是 `me/r0` |
| 快捷列表 · Gist 档 | 切到 Gist 后 `rows=1`，`title="演示用 Gist"`、`desc=no` |
| 加载冒烟：七路由 | 首页 / 我的 / 设置 / 通知 / 我的议题 / 我的拉取请求 / 我的 Gist，全部 `ERRS[0]`，0 个 JS 错误 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.131-arm64-v8a.apk`，1 244 476 字节，SHA-256 `a8dc2b5d402c00cbbf383ef7d00fba105b5b96c65d33d7e527ae09cdf292c23b`，SRC `ef270835290aca1d344e29a4df273a10d26c3d8b069357e7877a60f2864189bd`，源码包 7 468 715。

---

# GitLite v1.2.130（Gist 行标题改成描述、筛选框钉在顶上）

> 两件事：「我的 Gist」列表原来拿第一个文件名当标题、描述降级成第二行灰字，
> 一眼扫过去全是重名文件；现在标题就是描述、不再有副文字，没写描述的才退回文件名。
> 另外这一页的分段条与筛选框钉死在顶上，只有列表自己滚，从详情页返回还落在原处。
> 版本号 1.2.130 / versionCode 1002130。

| 位置 | 改动 |
| --- | --- |
| `gistRow` | 标题 = `description`（去掉 `mono tiny`），删掉 `.row-desc` 那一行；没描述时退回第一个文件名，再没有才显示「无描述」。行尾元信息（评论数 / 公开或私密 / 更新时间）不变。`data-q` 仍是「描述 + 全部文件名」，按文件名找 Gist 照样筛得到。三处调用（我的 Gist / 我 Star 的 Gist / 首页快捷列表）一起变 |
| `UI.listPanel` | 新增 `pin` 选项：给了就把「分段 + 筛选」装进 `.lp-head`、列表装进 `.lp-scroll`，外面套 `.lp-page`（竖向 flex、`height:100%`、自己 `overflow:hidden`）。滚动只发生在 `.lp-scroll` 里，头不参与伸缩 |
| 样式 | `.lp-page` / `.lp-head` / `.lp-scroll` 三条规则。刻意不用 `position: sticky`——安卓 WebView 里父级带 `-webkit-overflow-scrolling: touch` 时 sticky 常常不动（首页选择面板踩过一次）。类挂在页面自己画的 div 上，不挂 `#view`：`#view` 的类名换页时只清 `no-tabbar`，挂上去会漏到下一页（那页就变成不可滚） |
| 滚动记忆 | 新增 `Router` 内的 `scrollerOf(host)`：页面内有 `.lp-scroll` 就记它的 `scrollTop`，否则记 `#view`。离开页面记位置、返回还原都走它，否则 pin 页面（`#view.scrollTop` 恒 0）返回时永远落回顶部 |
| 还原时机 | `applyRestore` 从「同步一次 + rAF 一次」改成**每 60ms 重试、连试 12 次直到到位**：内容大多是异步画的，骨架撑不到原位置就会被夹回 0，等真列表落地才够得着。页面已换人（返回键比数据快）立刻停 |
| 我的 Gist 页 | `UI.listPanel(..., { pin: true })` |

**验证**（无头 Chromium + 原生桩，500×1084，列表桩喂 30 条 Gist）：

| 断言 | 结果 |
| --- | --- |
| 标题与副文字 | `title="演示用 Gist 0"`、`hasDesc=false`、`titleCls=row-title`（不再是 `mono tiny`） |
| 筛选框钉住 | 滚动区 709 高 / 内容 3434，滚到 2725 后输入框 `top` 前后都是 131、分段条都是 76；`#view.scrollTop` 始终 0 |
| 不被底栏压住 | 最后一行 `bottom=894`，底栏 `top=903` |
| 返回还原 | 滚到 400 → 换到设置页（`scrollMemo['#/gists']=400`）→ `history.back()` 后 `.lp-scroll.scrollTop=400` |
| 加载冒烟：六路由 | 首页 / 我的 / 设置 / 通知 / 我的议题 / 我的 Gist，全部 `ERRS[0]`，0 个 JS 错误 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.130-arm64-v8a.apk`，1 244 788 字节，SHA-256 `d56ffa9e38def71ca6126a1825f68dbd42185aa867ee6555c3956f6b0d856855`，SRC `5eb209e44181bd260f2cecfa7e8ceee7a12d79543488d36137f48d1878a08cd1`，源码包 7 468 158。

---

# GitLite v1.2.129（存储拆成 A / B 两棵树，清缓存只清 B）

> 把「删了会出事」和「删了没事」的文件彻底分开住：`files/a` 放设置与令牌（每种设置一个
> `prefs-<名字>.json`），`cache/b` 放下载残骸、APK 中转副本、临时文件。清缓存 = 清空 B，
> A 一个字节都不碰 —— 「哪些键算设置」的白名单连同 `prunePrefs` / `NATIVE_KEEP` 一起删掉。
> 版本号 1.2.129 / versionCode 1002129。

| 位置 | 改动 |
| --- | --- |
| 新增 `PrefsFile` | 一个 `<名字>.json` 就是一份设置（实现 `SharedPreferences`），落在 A 目录；先写 `.tmp` 再 rename，掉电不留半截文件；老版本 `shared_prefs` 里的 XML 首次读取时自动搬进来，存盘成功才清旧值，升级不用重设 |
| 新增 `AppStore` | 管 A/B 两个根（`files/a`、外部缓存 `b`，外部缓存拿不到退内部 `cache/b`）、`prefs` / `prefsB` 入口、`purge` 与读文件小工具；`dropLegacyDirs` 清掉老版本散在 A/B 之外的 `files/apks` 与外部私有目录残骸 |
| prefs 迁到 A | `JsBridge` 18 处、`DlDir`、`NotifWatchReceiver` 10 处、`SecurePrefs`（令牌密文）全部改走 `AppStore.prefs`；`ImageProxy` 的授权缓存属缓存性质，走 `prefsB` 落在 B，清缓存顺手带走 |
| 清缓存 | `clearCacheDeep()` 只剩四步：删空 B、清内部 `cacheDir` 内容、清通道测速存档两个键、清 WebView 的 `Cache`/`Code Cache`/`GPUCache`/`HTTP Cache`（再回 UI 线程 `clearCache/clearFormData/clearHistory`）。`prunePrefs`、`NATIVE_KEEP` 删除 |
| 临时文件归位 | APK 中转目录 `files/apks` → `B/apks`（`ApkProvider.openFile` 同步改，安装器仍走 content://）；下载中转/续传 → `B/stage`；两处抓流临时文件从 `cacheDir` 搬进 `B/stage`。放外部缓存是为了 `.part` 能 rename 进公共 Download，跨卷时退回拷贝 |
| 前端 | `Store` 去掉「原生 + localStorage」双写（localStorage 只在无桥的浏览器调试里兜底）；`translate.js` 自带的 localStorage 读写删掉；`clearAllData` 精简为「接口缓存 + 页面缓存 + 译文缓存 + 清老副本 + 原生清 B」，`KEEP_KEYS` / `SETTING_KEYS` 白名单从清理逻辑里退场 |
| 顺带 | 修掉 `translate.js` / `starlists.js` / `gql-lists.js` 里过时的「存 localStorage」注释；README 的存储与清缓存说明改写 |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 加载冒烟：七路由 | 首页 / 我的 / 设置 / 通知 / 我的仓库 / 探索 / 搜索，全部 `ERRS[0]`，0 个 JS 错误 |
| 清缓存 | 点「清除缓存」：toast「已清理」，`#sheet-root` 未进入 show（面板确实没了） |
| 原生侧 | `grep getSharedPreferences` 只剩 `PrefsFile` 里迁移老 XML 那一处；Java 编译 0 error |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.129-arm64-v8a.apk`，1 243 368 字节，SHA-256 `0424de57cc99909bb131056cf94a4699c48ce74db4a4d6030af13f1c1571eea1`，SRC `874c8440fbac9243f0a98b999459e0034ec6b6e89a4ed0403df64de0b5d697ae`，源码包 7 465 141。

---

# GitLite v1.2.128（三处小收拾：选择面板顶栏钉住、启动页可筛、清缓存一键）

> 三件：首页「选择」面板的筛选框不再跟着列表滚；设置页「启动页」的选择面板加了
> 筛选框；「清除缓存」撤掉面板，点一下即清、清完一句「已清理」。
> 版本号 1.2.128 / versionCode 1002128。

| 位置 | 改动 |
| --- | --- |
| 首页「选择」面板 | 以前用 `position: sticky` 把搜索框 + 仓库/Gist 切换 + 说明钉在 `.sheet-body` 顶部 —— 安卓 WebView 里 `.sheet-body` 带 `-webkit-overflow-scrolling: touch`，sticky 常常不生效，输入框照样跟着几百条 Star 滚走。改成两段式：弹层 body 加 `.pk-body`（竖向 flex、自己不再滚），头 `.pk-head` 不参与伸缩，`.pk-scroll` 是唯一滚动容器（`min-height: 0` 才不会撑破 body）。跟滚动实现无关，必然钉住 |
| 启动页选择 | `UI.choose` 新增第 6 个参数 `opt.search`：给了就在列表顶上挂一个筛选框，输入即按 label 过滤（本地筛，`data-q` 存小写文案）；筛选态下分隔线一律收起，一条都没留下时显示「没有匹配的项目」。「设置 → 启动页」传 `{ search: true }` |
| 清除缓存 | 整张面板撤掉（总计 / 各块 / 保留 / 清除 / 关闭 那一套）：点「清除缓存」直接调 `App.clearAllData()`，完成后 toast「已清理」；`data-busy` 防连点。规则未变，仍是那张白名单 —— 缓存全清，登录态与所有设置（首页挑的项目、Star 收藏夹、通知记账单）都留 |
| 顺带清理 | 面板撤掉后没人再调的：JS 的 `App.fmtBytes`、`App.cacheStats`，原生的 `JsBridge.cacheStats()` 与只给它供数的 `sumWebviewCache()`（`bytesOf` / `webviewDir` / `isWebviewCacheDir` 仍被 `clearCacheDeep` 用，保留）；`clearAllData` 不再记 `dropped` / `freed` 两个没人看的数，返回空 |
| 文案 | 新增 `已清理` 与 `筛选…`；删掉面板专属的 13 条死键（这台设备读不到占用明细…/ 网页缓存 / 图片与临时文件 / 安装包副本 / 下载残留 / 通道测速缓存 / 总占用（…同口径）/ 其余应用数据（…）/ 可清理 / 保留 / 清理中… / 没有可清理的内容了 / 清除），现 1471 条、重复键 0 |

**验证**（无头 Chromium + 原生桩，500×1084，弹层动画在截图里会冻在滑入中途，故截图加 `?noanim=1`）：

| 断言 | 结果 |
| --- | --- |
| 选择面板顶栏钉住 | 面板内容滚到底（`scrollTop` 807）后 `#pkq` 的 `getBoundingClientRect().top` 前后都是 1072，纹丝不动；body 带上 `sheet-body pk-body` |
| 启动页筛选 | 打开面板有筛选框、4 行；输「探」只剩 `explore`；输 `zzz` 可见 0 行且「没有匹配的项目」显出来 |
| 清缓存 | 点「清除缓存」：toast 文案「已清理」，`#sheet-root` 未进入 show（面板确实没了） |
| 加载冒烟：十路由 | 首页 / 我的 / 设置 / 探索 / 搜索 / 我的仓库 / 仓库 / 发布列表 / 通知 / 发布详情，全部 `ERRS[0]`，0 个 JS 错误 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.128-arm64-v8a.apk`，1 242 792 字节，SHA-256 `97551f99b968b0283ba7fc64f4b4fb9706d267710ac9438290a9bf7fe51c0d5e`，SRC `30942db2265c0f93f82758f8d26940a98951107455433359c871585540bbe2a3`，源码包 7 460 929。

# GitLite v1.2.127（发布菜单重排：多了三个入口，详情页也有 ⋮）

> 一件：发布条目的菜单里去掉「查看发布详情」，换成「查看仓库 / 查看最新发布页 /
> 复制最新发布页地址」；同一个菜单挂到发布详情页右上角的 ⋮ 上。
> 版本号 1.2.127 / versionCode 1002127。

| 位置 | 改动 |
| --- | --- |
| 菜单内容 | 去掉 `查看发布详情`（点条目本来就进详情，这一项是原地打转）；头三项改为 `查看仓库`（站内进仓库首页）/ `查看最新发布页`（站内进 `/releases/latest`，详情页对 `tag === 'latest'` 本来就有专门分支）/ `复制最新发布页地址`（复制 `html_url + /releases/latest`，走 `repo.html_url` 以兼容自建域名） |
| 权限 | 以前没有写权限时长按只弹一句「需要仓库写权限才能管理发布」，整张菜单打不开 —— 新加的查看 / 复制三项也就跟着点不到。现在查看三项谁都能点，管理项（编辑 / 转正 / 上传 / 删附件 / 删除）只在 `canPush` 为真时出现 |
| 单一实现 | `relMenu` 与它调用的 `setPrerelease` / `editRelease` / `upApkRel` / `delAssetRel` / `delRelease` 从 `tabReleases` 闭包里提到模块作用域，`repo` 改成第一个入参，导出 `window.ReleaseMenu.open(repo, rel)`；详情页与列表页共用这一份，不另写一套 |
| 详情页入口 | `P.release` 右上角新增 ⋮（`kebab-horizontal`）：点开时用缓存的 `/repos/{full}` 拿 repo（写权限、默认分支都要它），拿不到就退化成只有 `full_name` —— 那时管理项按无权限收敛，查看三项照常 |
| 删除 | `delRelease` 不再依赖闭包里的 `#rlist` 与 `box`：有行就摘行、这个 `.list` 空了才重画；详情页没有行（`el` 为 null），删完回发布列表，不留在原地显示一个已经不存在的版本 |
| 文案 | 新增 `查看仓库` / `查看最新发布页` / `复制最新发布页地址` / `已复制最新发布页地址` 四条与英文；删掉退场的 `查看发布详情`，现 1483 条、重复键 0 |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 列表长按 | 鼠标按住 700ms → 菜单项依次为「查看仓库 / 查看最新发布页 / 复制最新发布页地址 / 编辑发布详情 / 标记为预览版 / 上传 APK 附件 / 删除附件（1 个）/ 删除此发布」，`查看发布详情` 已不在 |
| 详情页 ⋮ | 点右上角按钮 → 同一串菜单项（含三项查看/复制），无重复入口 |
| 最新发布页路由 | `#/me/r1/releases/latest` 直开，`ERRS[0]`，正常渲染标题与正文 |
| 加载冒烟：十路由 | 首页 / 我的 / 设置 / 探索 / 搜索 / 我的仓库 / 仓库 / 议题 / 发布列表 / 通知，全部 `ERRS[0]`，0 个 JS 错误 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.127-arm64-v8a.apk`，1 244 920 字节，SHA-256 `3536115ac234e118c218c62f1e5a3cab818faf8a83cb917ca8129bb87a0ca27b`，SRC `3635ade622a3755bce7c7ac77df3e13e2a7da5d9d32af6a73712523282a34b7e`，源码包 7 460 699。

# GitLite v1.2.126（背景图并成一行：点选图、长按恢复默认）

> 一件：设置页「背景图」那行改名「设背景图」，去掉中间那层面板 —— 点一下直接开
> 文件选择器，长按恢复默认；设过图之后右侧改显示「长按恢复默认」。
> 版本号 1.2.126 / versionCode 1002126。

| 位置 | 改动 |
| --- | --- |
| 行名与取值 | 「背景图」→「设背景图」；右侧取值：默认时「默认」，设过图时「长按恢复默认」（替掉原来的「自定义图片」） |
| 去面板 | `bgSheet()` 整个删掉（连同它的一套 busy 标记、处理中态、两行按钮）。同一个动作原来要点开面板再点一次，现在一行两步：点击 / 长按 |
| 点击 | 直接 `App.pickBackground()`：选完图写库、重画设置页、toast「背景图已更换」；在选择器里返回则什么都不提示。行上仍保留 `data-busy` 防连点开两个选择器 |
| 长按 | `UI.bindLongPress(row, …, 550)` → `App.clearBackground()` + 重画 + toast「已恢复默认背景」；本来就没设过图时提示「当前就是默认背景」，不去动存储。长按松手系统补发的那下 click 由 `wasLong()` 吞掉，不会顺带再开一次选择器 |
| 文案 | 新增 `设背景图` / `长按恢复默认` / `当前就是默认背景` 三条与英文；删掉随之变死的 `背景图` / `自定义图片` / `选择本地图片` / `恢复默认背景` 四条，现 1480 条、重复键 0 |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 行文案 | 默认态 `设背景图 / 默认`；设过图后 `设背景图 / 长按恢复默认`，右侧不挤不换行 |
| 点击 | 触发 `pickFileDoc → _pick → readImageBase64 → _img → 写库`，`data-bg=photo`、`bgPhoto=true`，重画后行文案跟着变 |
| 长按 | 550ms 后 `data-bg` 撤掉、`bgPhoto=false`，行文案回「默认」；未设图时长按只给提示 |
| 加载冒烟：五路由 × 深色 | 全部 `ERRS[0]`，0 个 JS 错误 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.126-arm64-v8a.apk`，1 243 908 字节，SHA-256 `7bc7a9702a1a3a41a202ef7f3dc3386c1296baa643224309624e3cc469c1a375`，SRC `09b692c307ef4c65485bcfd5aa7e6d3f65a9f63821d4c37bd3d40b8ccfba7092`，源码包 7 458 825 字节。

# GitLite v1.2.125（选图没反应的真因：调错了对象）

> 一件：设置页「选择本地图片」点下去毫无反应。上一版改的是原生意图，这轮找到真因 ——
> 前端把桥方法挂在 `window.API` 上找，而选图那套方法一直在 `window.Native` 上。
> 版本号 1.2.125 / versionCode 1002125。

| 位置 | 改动 |
| --- | --- |
| 真因 | `bgSheet` 的能力判断是 `window.API.canPickDoc()`，`App.pickBackground` 是 `window.API.pickFile(...)` / `window.API.readImageBase64(...)`。这三个方法都只在 `window.Native`（api.js 的「原生桥」对象）上，`window.API` 只放网络与 GraphQL —— 于是 `canPickDoc` 取到 `undefined`，点一下直接 `return`（连原生都没调到），换掉这行还会再撞 `TypeError: window.API.pickFile is not a function` |
| 修法 | 两条调用改成 `window.Native.*`；`pickBackground` 先判 `typeof N.pickFile === 'function'`，并把同步抛的异常翻成 rejected Promise，交给面板 `.catch` 出 toast。以后这个按钮要么选图、要么报错，不会再静默 |
| 顺带修的两处同类错用 | `page-user.js` 的「下载 Gist ZIP」调 `window.API.downloadFile`（不存在）→ 改成 `window.Native.downloadFile`，按钮恢复可用；`md.js` 的 `headersFor` 调 `window.API.getToken`（不存在）→ 改成读 `window.Session.token`，私有仓库图片现在带得上 Authorization |
| 原生候选顺序 | `launchFileBrowser` 改成**不点名优先**（与仓库页上传附件那条路逐字一致，那条路在各家 ROM 上都实测能起），抛异常才逐个点名 `com.google.android.documentsui` / `com.android.documentsui`，最后 `ACTION_GET_CONTENT`；四道全失败才 `failPick` |
| 口径检查 | 加了一遍「`window.API.*` / `window.Native.*` 的每个被调用名字是否真的在那个对象上」的全量比对（先去注释再匹配）：现在 0 处不存在 |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 选图全链路 | 桩里点「我的 → 设置 → 背景图 → 选择本地图片」：`pickFileDoc` → `_pick` → `readImageBase64` → `_img` → 写库 → `data-bg=photo`、`bgPhoto=true`、面板自动关闭、按钮 busy 复位，一段不落 |
| 加载冒烟：六路由 × 深浅 | 12 次加载全部 `ERRS[0]`，0 个 JS 错误 |
| 桥方法比对 | `window.API.*` / `window.Native.*` 未定义调用 0 处 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.125-arm64-v8a.apk`，1 243 848 字节，SHA-256 `8333fa449d8649ad369ce367a71ee7919e43307d421dbbfd0ed75cb9a993a61e`，SRC `e94e1cf621ca38ae0f4b0c9f2f681353b580bf869582b65f1e0214c67656384f`，源码包 7 457 975 字节。

# GitLite v1.2.124（只留一套观感、文件选择器点名 DocumentsUI）

> 两件：把「iOS / Miuix」两套皮肤合成一套（Miuix），设置页那行「切换界面风格」开关删掉；
> 修「选择本地图片」点了没反应 —— 之前起文件选择器没点名包，部分系统直接把它吞了。
> 版本号 1.2.124 / versionCode 1002124。

| 位置 | 改动 |
| --- | --- |
| 只留一套观感 | `css/app.css` 里 Miuix 那块的令牌（色板、圆角、材质、导航面、tabbar 几何…）全部并进 `:root` / `html[data-theme="dark"]`，同名项取 Miuix 值、一个令牌只有一条声明；`html[data-style="miuix"]` 前缀从 27 条几何规则上剥掉，直接成为唯一的一套规则；`data-style` 全库 0 处引用 |
| 主题轴收敛 | 现在只剩 `data-theme="light" \| "dark"` 一根轴（`index.html` 根节点的 `data-style="ios"` 删除）。启动序里的 `applyUiStyle()` 一并去掉，`App.uiStyle` / `applyUiStyle` 两个方法删除 |
| 设置页 | 「切换界面风格」整行删除（连同它的 `uistyle` 分支与两条 toast）；设置组现在是 主题外观 / 背景图 / 代码字号 / 下载保存位置 / 当前形态 / 启动页 / 检测通知周期 |
| 死代码 | `switchItem()` 与新开关样式（`.sw` / `.switch`）随唯一调用方一起删掉；i18n 映射表清掉 3 条随之变死的键（`切换界面风格` / `已切换到 Miuix 风格` / `已切回 iOS 风格`），现 1481 条、重复键 0 |
| 选图无反应 | `launchFileBrowser` 改成**点名包名起意图**：`com.google.android.documentsui` → `com.android.documentsui` → 不点名 → `ACTION_GET_CONTENT`，四道全部失败才 `failPick`（会给提示，不再静默）。不做 `resolveActivity` 预检 —— Android 11+ 包可见性会让它恒返回 null。doc 模式不再加 `EXTRA_ALLOW_MULTIPLE`（本来只要一张，个别 ROM 的多选 UI 会把单选回调吞掉） |
| 注释口径 | 令牌区、皮肤段头、分隔线/页签那几处「两套皮肤 / iOS 那套」的说法全部改口；`--on-accent`、`--chip-bg`、`--bg-tint-*` 的说明按「只有一套」重写 |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 加载冒烟：首页 / 我的 / 设置 / 我的仓库 / 探索 / 搜索 × 深浅 | 12 次加载全部 `ERRS[0]`，0 个 JS 错误 |
| 观感 | 首页卡片、我的资料卡、设置组、胶囊底栏、20px 起画的分隔线逐张截图核对，与「原先开 Miuix 时」一致 |
| 背景图模式 | `?bg=1` 深浅两档遮罩仍是 `.80` / `.76`，正文与卡片可读性不受影响 |
| 令牌卫生 | `:root` 82 条 / 深色 55 条声明，无重复名；`data-style` 0 处；花括号平衡 |
| 选择器 | 四道候选都有 `try/catch` 兜底，最后一道失败走 `failPick`（界面上一定有 toast） |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.124-arm64-v8a.apk`，1 243 656 字节，SHA-256 `ce446d52b06c77ff679e44b8c72f6f26a53fe057e0ac27b4c6af95d4f1a0149e`，SRC `8eb50b8bcc96f18aa76f8d4ef31717bef076ef99644ce8ea6c5745592006d587`，源码包 7 456 794 字节。

# GitLite v1.2.123（背景图改用系统文件选择器，不再进相册）

> 一件：设置页换背景图时，选择器从「相册」换成**上传附件用的那套系统文件浏览器**。
> 版本号 1.2.123 / versionCode 1002123。

| 位置 | 改动 |
| --- | --- |
| 原生桥 | 新增 `pickFileDoc(id, accept)`：与 `pickFile` 同一套回调，但**强制**走 `launchFileBrowser`（`ACTION_OPEN_DOCUMENT`），不进相册降级链。相册只列媒体库（DCIM / Pictures / 截图），壁纸放在 Download、文档目录或某个 App 的文件夹里时翻不到；相册还要媒体权限，被拒就是一张空列表。`ACTION_OPEN_DOCUMENT` 按 URI 授权，不需要任何权限 |
| JS 桥 | `API.pickFile(accept, { doc: true })` 走新桥；配 `API.canPickDoc()` 做能力判断。老调用方（选 APK、上传附件）不传第二个参数，行为一字未变 |
| 背景图 | `App.pickBackground` 改成 `pickFile('image/*', { doc: true })`；面板里那行右侧的说明从「相册」改成「文件」，相关注释与 toast 文案一并改口 |
| 文案 | 映射表把 `相册 → Gallery` 换成 `文件 → Files`（`相册` 已无引用，一条不多一条不少） |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 加载冒烟：首页 / 我的 / 设置 / 探索 / 搜索 / 我的仓库 × 深浅 × iOS / Miuix × 有无背景图 | 48 次加载全部 `ERRS[0]`，0 个 JS 错误 |
| 设置页 | 「背景图」一行右侧显示「自定义图片 / 默认」；面板第一行 `选择本地图片 … 文件`，第二行仍是「恢复默认背景」 |
| 能力判断 | `API.canPickDoc()` 为真时面板才允许点；桩里没有 `pickFileDoc` 时给出「当前环境不支持选择图片」 |
| i18n | 1484 条键，重复键 0 条；`相册` 在正文里 0 处引用 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.123-arm64-v8a.apk`，1 246 188 字节，SHA-256 `fb5f4937d4b41e316e4a17bf2ab6ae78cafe10a22fa21a60a9be6bcdddd1a0fc`，SRC `54704dacf69198bc6af8b8721d31515eb82436c77e36f3919cab036a28cc1dbb`，源码包 7 456 997 字节。

# GitLite v1.2.122（设置页自定义背景图、存储统计对齐系统口径）

> 两件：设置页能换背景图了（本地图片、可恢复默认）；「清除缓存」报的占用
> 跟系统设置里的「用户数据」差一大截。
> 版本号 1.2.122 / versionCode 1002122。

| 位置 | 改动 |
| --- | --- |
| 设置页新增「背景图」 | 紧跟「主题外观」下面，右侧显示「默认 / 自定义图片」。面板两项：从相册选一张、恢复默认（只在设过之后出现）。换完重画当前页，右侧文案跟着变 |
| 选图与降采样 | 走 `API.pickFile('image/*')` → 新桥 `NativeBridge.readImageBase64`：原生 `inJustDecodeBounds` 量尺寸 → `inSampleSize` 预缩（解码阶段就不分配全尺寸位图）→ `createScaledBitmap` 缩到长边 1440 → 按 EXIF Orientation 摆正 → JPEG q82。前端 canvas 方案被否：一张 12MP 照片在 WebView 里解码就是 48MB 位图，加 canvas 副本与 `toDataURL` 字符串，中低端机直接闪退 |
| 图片存哪 | IndexedDB（库 `gh_bg`、键 `img`），设置里只留 `bgPhoto` 一个开关位。不塞 settings JSON：几百 KB 会让每次设置读写都拖着它走，还会撞 localStorage 的 5MB 配额 —— 撑爆之后 `Store.set` 是静默失败的 |
| 画布 | 新增令牌 `--bg-image`（默认 `none`）与 `--bg-photo-veil`；`#view` 的 `background-image` 多一层 `var(--bg-image)`（压在底色渐变上、三团色晕下），最上面加一层遮罩。`html[data-bg="photo"]` 把三团色晕置透明（它是给纯色画布造起伏的，压在人像上只剩脏色），四套皮肤各给一档遮罩：浅 `.74`、深 `.70`、Miuix 浅 `.80`、Miuix 深 `.76` |
| 清缓存不动背景图 | 与「保留全部设置」同一口径：`clearCacheDeep()` 只清 WebView 的 `Cache` / `Code Cache` / `GPUCache` 目录，IndexedDB 不在其中 |
| 存储统计口径 | 原生 `cacheStats().total` 改成**系统「用户数据」同口径**：`dataDir` 整棵 + 外部私有目录 + 外部缓存。旧口径只把 apks / stage / cache / extCache / prefs / app_webview / probe 加起来，漏了 `databases`、`code_cache`、`filesDir` 其余内容、`no_backup`、外部私有目录里的其它文件 —— 面板 6MB、系统写着 40MB 就是这么来的 |
| 面板改成能对上的账 | 第一行「总占用（与系统「用户数据」同口径）」，下面五行分项，最后一行「其余应用数据（会保留：登录、设置、离线存储）」＝ 总计 − 可清理。三个数自洽，拿计算器按得出来。`prefs` / `webview` 两个字段与旧的「设置与本地存储」一行一并删掉 |
| 文案 | 新增 10 条中文与对应英文；删掉因此变死的「设置与本地存储」「（会保留）」「当前占用」三条，顺手清掉映射表里 3 组重复键（`通道测速缓存` / `恢复默认` / `名称`） |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 48 次加载：首页 / 我的 / 设置 / 探索 / 搜索 / 我的仓库 × 深浅 × iOS / Miuix × 有无背景图 | 全部 `ERRS[0]`，0 个 JS 错误 |
| 清缓存面板实测文案 | 总占用 40.0 MB ＝ 网页缓存 3.0 + 图片与临时文件 6.0 + 安装包副本 1.2 + 下载残留 717 KB + 通道测速 96 B + 其余 29.1；可清理 10.9 + 保留 29.1 ＝ 40.0 |
| 背景图层级 | 有图时色晕为 `transparent`、图片在遮罩下可见（深 / 浅 / Miuix 深 / Miuix 浅四张截图逐张看过）；无图时 `--bg-image: none`，画布与 1.2.121 逐像素一致 |
| i18n | 1485 条键，重复键 0 条；本次新增的 10 条都有英文，删掉的 3 条无残留引用 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.122-arm64-v8a.apk`，1 245 648 字节，SHA-256 `b2f85b6a9c2235bf989dc784dfe2190f770c393d78478219b342956eb22a71ba`，SRC `4c3276a4420836f3a5be5c397605e9d0b1a9526fe94ffa01dc8ccccb5ec5d668`，源码包 7 454 509 字节。

# GitLite v1.2.121（全局配色令牌化收口、画布背景重绘、界面风格开关改名）

> 三件：首页卡片里那枚自定义按钮的配色跟全局不是一套（顺带把全应用扫了一遍）；
> 背景图案（斜纹 + 三团色晕）重新设计；「Miuix 界面风格」开关改名。
> 版本号 1.2.121 / versionCode 1002121。

| 位置 | 改动 |
| --- | --- |
| 全局令牌 | 新增 `--bg-top / --bg-bottom / --bg-tint-1..3`（明暗各一组，两套皮肤再各一组）、`--on-accent`（accent 实底上的字）、`--chip-bg`（搜索框 / 分段控件 / 芯片共用的灰槽）、`--sheen-hi / --sheen-lo`（玻璃面上缘受光、下缘背光）、`--shadow-card`（面浮起来的投影）。卡面、灰槽、主按钮字色、页签下划线、目录图标、成功 / 危险色、通知红点，全部改成取这几条令牌 —— 换主题、换皮肤只改令牌，不再一百多处各写一个色值 |
| 画布背景 | `#view` 原来铺「45° 斜纹 + 三团色晕 + 盖一层纯色」，深色另写一段、Miuix 再拿一段把它抹平。现在一条规则：上蓝、右上紫、左下暖三团色晕 + `--bg-top → --bg-bottom` 竖向渐变，明暗与皮肤只换令牌。`background-attachment: fixed` 保留（玻璃折射靠背景相对静止）。`body` 底色改取 `--bg-bottom`，屏幕最下面那一线不再差出一层色阶 |
| 原生色带 | `applyTheme` 里 `meta[theme-color]` 改读 `--bg-top`、`setStatusBar` 的色带改读 `--bg-bottom`（读不到再退 `--canvas`），不再用 GitHub 那对旧值 `#010409` / `#0d1117` 兜底 |
| 首页自定义按钮 | 去掉与 `.qgrid` 重复的那条分隔线（两条叠在一起是一条加粗的黑线）；面改为透明（原先铺 `var(--bg)`，白压白只剩一条描边），按压态改取 `--btn-bg-hover` |
| 清死回落 | `--card` / `--text`（议题模板里根本不存在这两个令牌，永远回落成 GitHub 深色）、`--bg-muted`（三处按压态）、`--fg-dim` / `--line` / `--fg-subtle` 之外的 `--bg-subtle` / `--fg-default` —— 全部改成真实存在的令牌 |
| 删死令牌 | 无人消费的 `--accent-emphasis`、`--btn-primary-fg`、`--diff-add-gutter`、`--diff-del-gutter`、`--done-subtle`、`--nav-blur`（三处定义 + 一条讲「兜底值」的注释，那条注释描述的兜底根本不存在）、`--nav-sat` 一并删除；i18n 里那条玻璃开关时代的孤键「开启：底栏是悬浮的磨砂胶囊」删掉 |
| JS 内联色 | 议题模板卡片（改 `--bg` 系令牌与透明底）、仓库空态虚线框（`--accent` + `--accent-subtle`）、代码行命中高亮（`--accent-subtle`）、翻译页分隔线（`--border-muted`）、选择芯片（`--on-accent`）、上传成功块（`--chip-bg`）、开关文案 |
| 开关改名 | 「Miuix 界面风格」→「切换界面风格」，英文 `Switch interface style` |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 首页 / 我的 / 通知 / Star / Gist / 设置六路由 × 深色 + Miuix 浅色 | 0 个 JS 错误 |
| 令牌交叉核对（`var(--x)` 是否都有定义） | 只剩 `--ui-scale` 一处（运行时由 `applyDeviceClass` 注入，恒有值）；定义但无人引用的令牌 0 条 |
| i18n 死键 | 1476 条键，正文里找不到对应中文的 0 条 |
| 四套皮肤截图 | 浅色顶部淡蓝、底部偏冷灰，深色顶部偏蓝、底部近黑；卡片白压在浅底上仍分得清面 |
| 包内前端 | `verify-apk-web.py`：31 个文件，0 个有问题 |

包信息：`GitLite-1.2.121-arm64-v8a.apk`，1 240 384 字节，SHA-256 `bfd61ce9fa0417f7c45f5ff82c7f8c055501b0080341c3712857a1afadfa6bb8`，SRC `e0cee42b3206f991a371df56d1e68154b7d47aa68c4e4c804b8b2e8f4380cc8b`，源码包 7 446 872 字节。

# GitLite v1.2.120（玻璃铺满全应用、首页六格统一字号配色、清缓存面板瘦身）

> 五条：首页卡片里「我的仓库 … 我的组织」的字和上面那格不是一家的；玻璃效果
> 只有顶栏底栏弹层是真的，卡片按钮列表都被各自的实色底盖住了；「我的」页脚
> 那段切换账号说明；风格开关的名字；清除缓存面板顶部的说明与那枚勾选框。
> 版本号 1.2.120 / versionCode 1002120。

| 位置 | 改动 |
| --- | --- |
| 首页六格 | 六格原来写死内联样式：`font-size:11px`、`color:var(--fg-muted)`、每格铺 `background:var(--bg)`。字比上面那格小一号、颜色更淡，六格拼起来还是一块实色板。现在收进 CSS（`.qgrid`）：字号 13px 走 `--ui-scale`、颜色 `--fg`、字重 400，和全局正文一档；底色透明、分隔线用发丝线，末行不画下边框（那已经是卡片的底边） |
| 玻璃铺开 | 卡片 / 列表 / 分组原来就挂着 `#lens-soft`，但里面的行、按钮各铺一层 `var(--bg)` 实色 —— 玻璃全被盖住，看外面是一块塑料。现在行一律透明（`.list-row/.set-row/.hist-row/.notif/.event/.comment`），按压反馈保留；按钮改用新令牌 `--glass-btn`（浅 `rgba(255,255,255,.52)`、深 `rgba(255,255,255,.08)`、Miuix 各自一档）并挂 `saturate(180%) blur(10px)`，实心主按钮不吃这条 |
| 材质参数统一 | 面罩厚度、模糊、饱和度从写死的 `.62 / 160% / 16px` 换成 `calc(var(--material-veil) + .26)` 与 `var(--material-sat) / var(--material-blur)` —— 和顶栏、底栏、弹层同一组令牌，整体调玻璃只改那三个数 |
| 兜底 | `data-glass-support="0"`（老 WebView 不认 backdrop-filter）原来只兜顶栏底栏和提示条，卡片、弹层、按钮会变成薄纱透字。补上：这些面在不支持时回到不透明 `var(--bg)` |
| 我的页脚注 | 删掉「点「切换账号」可在已登录过的账号之间切换…」那一段，`settings.note.embedded / settings.note.switch` 两条文案键与英文映射一并清掉（未登录时的登录说明保留） |
| 风格开关 | 「Miuix 风格」→「Miuix 界面风格」，英文 `Miuix interface style`，与上面那行「主题外观」同一套叫法 |
| 清除缓存 | 面板只剩账目：顶部那段「清除接口缓存…登录状态都会保留…收藏夹也会保留」和「同时清除勾选设置」的勾选框都撤了。规则收敛成一条 —— 缓存清掉、登录与所有设置（含首页挑的仓库、探索页活动分类、Star 收藏夹）一律保留，`App.clearAllData()` 不再收参数，`picks` 分支与相关文案键一起删掉 |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 计算样式（浅） | `.card` `rgba(255,255,255,.56)` + `url(#lens-soft) saturate(1.8)`；`.list-row` 背景 `rgba(0,0,0,0)`；`.btn` `rgba(255,255,255,.52)` + `saturate(1.8) blur(10px)` |
| 计算样式（深） | `.card` `rgba(28,28,30,.64)`；`.btn` `rgba(255,255,255,.08)` |
| 六格 | `.qgrid > button` 13px / 400，颜色与 `.hs-label` 同为 `rgb(0,0,0)`（深色同为 `rgb(255,255,255)`），图标同色 |
| 清除缓存 | 面板只剩账目与「取消 / 清除」，无说明段、无勾选框 |
| 冒烟 | 四组 × 十四路由 = 56 次加载，`ERRS []`，0 JS 错误 |
| 包 | 包内前端 31 文件 0 问题；CSS 696 条规则 0 语法错误 |

包信息：`com.githublite.app` 1.2.120 / 1002120，APK 1 240 212 字节，SHA-256 `0ada1c29…aefd390cd`，
SRC_SHA256 `ac6a794d…fbf84a`，源码包 7 446 720 字节。

# GitLite v1.2.119（搜索框聚焦蓝边圆角、按钮与列表分隔线看得清）

> 两条：搜索页输入框激活时，那条蓝边是方角的；按钮和列表分隔线太淡，
> 页面底色与卡片同色之后几乎看不见边。版本号 1.2.119 / versionCode 1002119。

| 位置 | 改动 |
| --- | --- |
| 搜索框聚焦 | 蓝边原来画在 `input` 自己身上（`.input:focus`：10px 圆角 + 3px 外光晕），而外层灰槽是 12px（Miuix 是胶囊）且 `overflow:hidden` —— 光晕被裁、圆角对不上，眼睛看到的是一个直角蓝框。现在 `input` 的框/圆角/光晕全撤掉，改由槽用 `box-shadow: inset 0 0 0 1.5px accent, 0 0 0 3px accent-subtle` 描边：圆角与裁切由槽自己决定，完全贴合，也不改任何尺寸（不会因加边框而挤动文字） |
| 边线令牌 | `--border` 浅 `.18→.26`、深 `rgba(84,84,88,.65)→rgba(130,130,140,.55)`；`--border-muted` 浅 `.13→.16`、深 `.45→.30`；Miuix 浅 `.12/.07→.16/.10`、深 `.12/.07→.18/.12`。上一版把页面底色统一成卡片色之后，`.13` 这一档在白底上等于没有 |
| 按钮边线 | `.btn` 原来 `border-color: transparent` + `background: var(--btn-bg)`（浅色就是纯白），白压白只剩文字。现在描 `var(--btn-border)`（浅 `.22`、深 `rgba(130,130,140,.50)`、Miuix 相应提高一档）；`.btn.primary` 保持无描边，深边压在实色 accent 上只会显脏 |
| 列表分隔线 | `.list-row` / `.set-row` / `.hist-row` 的分隔线本来就吃 `--border-muted`，令牌提档后跟着变清楚；Miuix 的 20px 内缩不受影响 |

**验证**（无头 Chromium + 原生桩，500×1084）：

| 断言 | 结果 |
| --- | --- |
| 聚焦（iOS 浅） | `input` 自身 `border-radius: 0`、`border: 0`、`box-shadow: none`；外层槽 `border-radius: 12px`，聚焦时 `inset 0 0 0 1.5px accent` + `0 0 0 3px accent-subtle`，四角沿 12px 圆弧（放大 4 倍对比截图确认） |
| 聚焦（Miuix） | 槽为胶囊，蓝边沿胶囊弧度收口 |
| 聚焦（深色） | 同上，强调色为 `#0a84ff` |
| 边线 | 首页 / 我的 / 设置 / 仓库页（浅+深）截图：卡片、按钮、列表分隔线均可见，无「白压白」 |
| 冒烟 | 四组 × 十二路由 = 48 次加载，`ERRS []`，0 JS 错误 |
| 包 | 包内前端 31 文件 0 问题；CSS 688 条规则 0 语法错误 |

包信息：`com.githublite.app` 1.2.119 / 1002119，APK 1 240 648 字节，SHA-256 `a6ad2f0b…be83de24`，
SRC_SHA256 `e3065b2e…a36c0ab`，源码包 7 445 731 字节。

# GitLite v1.2.118（文件页横条合并、页底色改成卡片色、Miuix 不再改高度）

> 三条需求：文件详情页点「源码」或双击正文后，换行开关与「取消 / 提交更改」要和
> 「渲染」按钮同一排；首页顶部卡片与我的资料卡跟着全局主题和皮肤走，并把全局背景色
> 换成首页卡片的底色；开了 Miuix 之后底栏、我的页与设置页的行高变化太大。
> 版本号 1.2.118 / versionCode 1002118。

| 位置 | 改动 |
| --- | --- |
| 文件页横条 | Markdown 那条「渲染 / 源码」原来只放两枚按钮，代码态又在它下面另起一条 `.code-tools` 放「不换行」—— 两条细横线叠着，白白吃掉两三行代码的高度。现在这条横条有 `#fbar`，代码态的工具按钮挂进它的右端（`.code-tools.in-bar`，不画底色和分隔线），就地编辑时「取消 / 提交更改」也追加在这里：一条横线、一排按钮 |
| `paintCode` | 多认一个可选参数：给了横条选择器就复用它，不给（普通代码文件、无「渲染」按钮可对齐）仍自己起一行 |
| 资料卡 | `.profile-head` 原来自己写了一份 `background: var(--bg)` + `border: 1px solid var(--border)`，和首页那张卡各走一套。现在把它并进 `.card, .set-group, .list` 那一组（浅色是玻璃面、Miuix 是实色面、深色各有各的），只留自己的外边距与内边距 |
| 全局底色 | `--canvas` / `--canvas-inset` 从固定的灰（浅 `#f2f2f7`、深纯黑、Miuix `#f5f5f6`）改成 `var(--bg)`，即与卡片同色：页面不再垫一层灰底，卡片靠投影和一条发丝线交代边界（白压白没有线就分不清，这条线是底色统一之后必须补的） |
| Miuix 高度 | 上一版把 `--appbar-h` 52→56、`--tabbar-h` 64→60、行高 52→56，开关一按整页都在变胖变矮。这三个覆盖全部撤掉，只保留真正属于皮肤的部分（色板、18px 圆角、胶囊、实色面、20px 分隔线起画） |

**验证**（无头 Chromium + 原生桩，500×1084，iOS / Miuix × 浅 / 深 四组）：

| 断言 | 结果 |
| --- | --- |
| 文件页 | `README.md?view=src`：渲染、源码、不换行同在一条横条上（`#fbar` 一行），代码首行紧跟其下 |
| 就地编辑 | 双击代码行进入编辑后，横条右侧依次是「不换行 / 取消 / 提交更改」，编辑器在其下铺开 |
| 高度一致 | 四组实测 `tabbar=64.0`、`appbar=76.0`（含 24px 状态栏）、`setRow=46.0`，iOS 与 Miuix 完全相同 |
| 底色 | `--canvas` 与卡片同色：浅 `#ffffff`、深 `#1c1c1e`（Miuix 深 `#1a1a1a`），`body` 背景随之 |
| 冒烟 | 四组十四路由 + 设置页弹层，`ERRS []`，0 JS 错误 |
| 包 | 包内前端 31 文件 0 问题 |

包信息：`com.githublite.app` 1.2.118 / 1002118，APK 1 240 300 字节，SHA-256 `bf8017b9…45e126f`，
SRC_SHA256 `5bf5b876…7fc358b`，源码包 7 444 385 字节。

# GitLite v1.2.117（Miuix 皮肤：明暗两套完整配色 + 设置页切换开关）

> 两条需求：上一版的星标对齐先推仓库、更新 README、发布版本（1.2.116，已完成）；
> 然后参考 `flutter_miuix` 做一套能同时适配深色与浅色的全局主题方案，并在设置页
> 「主题外观」下面加一个切换开关。版本号 1.2.117 / versionCode 1002117。

皮肤不是「再写一套页面样式」，而是**第二条轴线**：

```
data-theme = light | dark     明暗（跟随系统 / 手选）
data-style = ios | miuix      皮肤（色板 + 形状 + 材质）
```

两个属性互不复写，所以「深色 + Miuix」「浅色 + Miuix」「浅色 + iOS」都能独立成立。
落地时只加了两段令牌块和一组几何覆盖，页面结构一行没动 —— 组件本来就用 `var()`
取色取圆角，换皮时自动跟着走，不需要为每个页面写第二遍。

| 位置 | 改动 |
| --- | --- |
| 色板（浅） | primary `#3482FF`、error `#E94634`，onPrimary 恒白；面 `#FFFFFF` / canvas `#F5F5F6`，三级文字 56% / 32% 黑 |
| 色板（深） | primary `#277AF7`、error `#F12522`；面 `#1A1A1A` / canvas 纯黑，表面容器 `#2A2A2A` |
| 形状 | 卡片 / 分组圆角 12 → **18px**，弹层 24px、按钮 12px、输入框 14px；搜索框、标签、分段控件、toast 一律**胶囊**，勾选框由圆角方块改**圆勾**；行高 52 → 56px，分隔线起画位置 15 → 20px 且不再顶到右边缘 |
| 材质 | 卡片从「半透纱 + 折射」改成**实色面 + 一层薄影**（HyperOS 的分组本来就是实面），并顺手关掉这几块上的 `backdrop-filter`；画布那一层为液态玻璃准备的色晕与斜纹一并撤掉（卡片不再是纱，那层原料没人用了，留着只是给整套配色染上一层蓝橙）；顶栏 / 底栏仍是磨砂，模糊 16 → 24px，噪点与高光压淡 |
| 开关 | `App.uiStyle()` / `App.applyUiStyle()` 读写 `ui_style`（只认 `ios` / `miuix`，脏数据回落默认），启动序列里排在 `applyTheme` 之前 —— 状态栏底色取 `--canvas`，皮肤先定才不会差一格；设置页「主题外观」下方新增一行带开关的设置项，点整行即切，切换后 `Router.reload()` 并把 `meta[theme-color]` 按新皮肤重算 |
| 文案 | 新增「Miuix 风格」「已切换到 Miuix 风格」「已切回 iOS 风格」三条英文对照，界面不出现中英混排 |

**验证**（无头 Chromium + 原生桩，四组组合各跑一遍十四路由 + 设置页弹层）：

| 断言 | 结果 |
| --- | --- |
| 冒烟 | iOS 浅 / iOS 深 / Miuix 浅 / Miuix 深，四组 `ERRS []`，0 JS 错误 |
| iOS 皮肤没被带动 | 同尺寸逐元素比对 98 项计算样式：只差设置页那一组的高度 276 → 328px（多了一行 52px 的开关行），其余字段逐字节相同 |
| 皮肤真的换了 | Miuix 深色：卡片 `#1a1a1a`、canvas 纯黑、强调色 `rgb(39,122,247)`；浅色：卡片纯白、canvas `#f5f5f6`、强调色 `rgb(52,130,255)` |
| 开关可点 | 点那一行后开关变蓝、整页立刻换成 Miuix（卡片实心、圆角 18px、行高 56px），不需要重启 |
| 样式表 | tinycss2 解析 685 条规则、0 语法错误；包内前端 31 文件 0 问题 |

包信息：`com.githublite.app` 1.2.117 / 1002117，APK 1 239 552 字节，SHA-256 `570d73c1…4f92e5bf`，
SRC_SHA256 `d15bf978…0962deb0`，源码包 7 442 457 字节。

# GitLite v1.2.116（首页选择面板右侧星标纵向对齐）

> 一条需求：首页「选择」面板里，列表项右侧的星型图标要保持纵向对齐。
> 版本号 1.2.116 / versionCode 1002116。

| 位置 | 改动 |
| --- | --- |
| 右侧那一列 | 原来是「一行内联 flex + `margin-left:auto` + 图标与数字挤在同一个 span 里」，整块右边缘贴着行尾对齐 —— 星数 9 / 128 / 1.2k 位数不同，图标就跟着数字往左漂。现在拆成图标一格（`.opt-pk-ico`，`flex:none`）+ 数字一格（`.opt-pk-num`，`min-width: 3em`、右对齐、`tabular-nums`），图标先对齐，位数再多也只往左长 |
| 结构搬进样式表 | 原来勾选方块与标题的宽度、省略号都是写在 `optInner()` 里的行内样式，现在收进 `.opt-pk-box` / `.opt-pk-title` / `.opt-pk-side` 三个类，行里只剩内容 |
| Gist 行 | 右侧是「N 个文件 · 5 天前」，文字本来就长，`min-width` 归零（`.opt-pk-num-gist`），不跟仓库行一起定宽 |

**验证**（无头 Chromium + 原生桩；桩里让 `/user/starred` 返回星数 5 / 128 / 1240 / 9 四条，才看得出位数差）：

| 断言 | 结果 |
| --- | --- |
| 图标纵向对齐 | 四行的星标 `left` **全部 408.00**（改前 448 / 439.41 / 436.64 / 448，最大差 11.36px） |
| 数字列 | 四行数字盒等宽 36px、右边缘都在 460，行尾 476（内边距 16 未被挤压） |
| 勾选块 | 四行同在 40，宽 20 |
| 冒烟 | 面板渲染 5 行、0 JS 错误；十个路由冒烟 0 JS 错误；包内前端 31 文件 0 问题 |

包信息：`com.githublite.app` 1.2.116 / 1002116，APK 1 236 328 字节，SHA-256 `1deb4bd3…abdf614`，
SRC_SHA256 `cdbb8400…2accbe69`，源码包 7 437 647 字节。

# GitLite v1.2.115（去掉「iOS 风格」开关，只留一套界面；样式表合并成单一出处）

> 三条需求：先把上一版推到仓库、更新 README、发版（1.2.114，已完成）；然后移除「iOS 风格」开关，
> 只保留这一套样式，删掉其它形态相关的样式代码，并把各页面元素再往 iOS 观感上收一收。
> 版本号 1.2.115 / versionCode 1002115。

| 位置 | 改动 |
| --- | --- |
| 设置页 | 「主题外观」组里那一行删掉，`switchItem` 整个函数随之删掉（删后没有调用者） |
| 偏好与接口 | `navGlass` 偏好、`App.navGlass` / `applyNav` / `setNavGlass`、`applyTheme` 里那处按形态二选一的状态栏底色，全部清掉；`api.js` 默认设置里的这个键也删了（老存档残留没人读，清缓存顺手清掉） |
| 文案 | `settings.glass` / `.on` / `.off` 三条键与四条 toast 文案一并删掉，不留死键 |
| 样式表 | `app.css` 里 92 条 `html[data-nav="glass"]` 覆盖规则去掉前缀、classic 两块朴素变量整段删除；毛玻璃的几何量与浅深两套色板并入 `:root` 与 `html[data-theme="dark"]`（即主题默认值本身）。2666 → 2408 行 |
| 去重 | 同选择器里被覆盖层压着的旧声明删掉 106 条；另有 3 条靠 `html[data-nav]` 那点权重才成立的声明就地删掉（`.btn.primary` / `.chip.active` 的 `border-color`、`.search-input input` 的 `border`） |
| 降级组 | 不认 `backdrop-filter` 的老 WebView 那三组摘掉形态前缀，模糊仍旧退成不透明面 |
| 注释 | 两段讲「玻璃 / classic 两档」的说明、`#tabbar` 里的开关注释、`app.js` 两处「iOS风格」字样，全部改成「只有这一套」的说法 |
| 圆角 | 代码块、编辑器、上传项、新建仓库单选卡 6px → 10px，克隆地址分段 6px → 9px，与输入框 / 卡片同一档 |

**验证**（无头 Chromium + 原生桩，tinycss2 做 token 级合并）：

| 断言 | 结果 |
| --- | --- |
| 合并前后渲染一致 | 14 个路由 + 设置页弹层、每元素 98 项计算样式、明暗两套：与改动前**逐字节相同**（`ALLHASH` 一致），0 JS 错误 |
| 唯一保留的差异 | `#clone-seg` 圆角 6px → 9px（本版故意收的），其余 13 个路由 0 差异 |
| 权重这课 | 去掉前缀会掉权重：漏了补偿，`.btn.primary` 的 `border-color` 反盖 `.btn` 的 transparent、搜索框多出 1px 描边、选中胶囊文字变蓝 —— 三处都踩到并修掉 |
| 偶发抖动 | 指纹同一份 CSS 偶发不同，逐元素比过是底栏选中格切换瞬间的 `.tab` 颜色，与样式无关 |
| 冒烟 | 十个路由 + 弹层全渲染、0 JS 错误、无 `undefined`；包内前端 31 文件 0 问题 |

包信息：`com.githublite.app` 1.2.115 / 1002115，APK 1 235 944 字节，SHA-256 `2282620e…e5d38247e`，
SRC_SHA256 `e4442b81…4403ff57`，源码包 7 436 599 字节。

# GitLite v1.2.114（首页快捷列表加仓库 / Gist 切换条，主题圆角）

> 一条需求：首页「快捷列表」顶部加一条「仓库 / Gist」切换按钮，照「我的 Star」那条来，
> 并且这条切换按钮要用主题圆角。版本号 1.2.114 / versionCode 1002114。

| 位置 | 改动 |
| --- | --- |
| 切换条 | 「快捷列表」标题下加一条两档切换条，用的还是「我的 Star」那条的同一个 `UI.pairTabs`（现在三处共用：首页快捷列表、我的 Star、首页 →「选择」弹层） |
| 切档只本地筛 | 首页这些项目是当初勾选时存下的快照，两档数据都在手里，切档只重画列表、**一个请求都不发**；标题旁的小数字改成跟随当前这一档（等于「下面一共几条」） |
| 落在哪一档 | 只勾过 Gist 的人不该每次进首页先看一个空列表：记住的那档没内容就落到有内容的那档（这个「停在哪」只存内存，不写设置） |
| 空档提示 | 某一档真没东西时给一行「这一档还没有挑过项目」，配了英文 |
| 主题圆角 | `.tabs.pair` 从「整条横带 + 橙色下划线」改成一枚分段控件：轨道取 `--btn-bg` + `--btn-border`、圆角取 `--radius`，选中的一格用 `--bg` 浮起（内层圆角 `calc(--radius - 3px)`），并去掉 `.tabs` 带来的贴顶与底边线 |
| 留白归调用点 | 组件本身不带左右留白，外面套 `.tabs-pad`（贴在分组标题下面的再加 `sec`）。这样「我的 Star」里能和上面的筛选框左右缘对齐、弹层里跟着弹层自己的内边距走，两种底栏形态（玻璃 / 经典）各有一份内边距 |

**验证**（无头 Chromium + 原生桩，两个仓库 + 一个 Gist 的快捷列表）：

| 断言 | 结果 |
| --- | --- |
| 两档切档 | 默认停「仓库」2 行；点 Gist → 1 行（该行 `data-go="/gist/g1"`）、按钮选中态跟着走；点回仓库 → 2 行 |
| 计数跟随 | 标题小数字 2 → 1（切档后不再是固定的总数 3） |
| 主题圆角 | 玻璃形态 12px、经典形态 8px，都等于当下的 `--radius`；按钮 `border-bottom: 0`；内层圆角 9px / 5px；选中格与未选格底色不同 |
| 不再贴顶 | `position: static`，跟着内容滚 |
| 与标题对齐 | 相对「快捷列表」标题文字起点：玻璃 left+0 / right+0，经典 left+0 / right+0 |
| 我的 Star | 那条切换条仍在、圆角在、与上面筛选框左右缘 left+0 / right+0，两格合计宽 488（平分整行） |
| 选择弹层 | 弹层里那条照旧（圆角 12px、宽 472，没被挤变形） |
| 列表结构 | 行仍是 `.list` 的直接子元素（没多套 wrapper，`:last-child` 去底边照旧） |
| 冒烟 | 十个路由全渲染、0 JS 错误、页面上无 `undefined`；包内前端 31 文件 0 问题 |

包信息：`com.githublite.app` 1.2.114 / 1002114，APK 1 243 404 字节，SHA-256 `315eb277…1835e3c91`，
SRC_SHA256 `bee0aad8…5dcd4248`，源码包 7 442 716 字节。

# GitLite v1.2.113（查看合集返回回到面板、通知页菜单可改周期、周期默认 5 分钟）

> 两条需求：从「查看合集」里点进某一页，按返回要回到那张面板（不是一张光秃秃的「我的」）；
> 通知页的菜单里加「检测通知周期」，周期默认值从 15 分钟改成 5 分钟。
> 版本号 1.2.113 / versionCode 1002113。

| 位置 | 改动 |
| --- | --- |
| 查看合集返回 | 面板不是路由，换页时 `Router.render` 一定会把弹层整叠收掉 —— 于是在「我的仓库」按返回只剩一张「我的」页。现在行点击时记下「从面板出去的」（连登录名一起记，换号后不会开错人的），回到「我的」页时**再开一次**，返回键因此退回上一屏。只认「回退」那一次渲染（`Router.backNav`），点底栏横着回到「我的」不会莫名弹面板 |
| 再按一次返回 | 面板不写历史，所以第二次返回是关掉面板、仍停在本页，第三次才回上一页 |
| 最近动态 | 不再先关合集再开：`UI.sheet` 本身就是层栈，直接叠上去，返回一次关掉动态、合集面板原样还在（DOM 押着没销毁，滚动位置与内容都在） |
| 通知页菜单 | 菜单末尾加「检测通知周期」，就地改完就地生效，不必先退回「设置」再翻回来 |
| 周期面板 | 从 `page-user.js` 搬到 `App.notifPollSheet`：设置页那一行与通知页菜单项共用同一份实现（原来只有 page-user 里一个局部函数，别处调不到） |
| 默认 5 分钟 | 前端 `App.notifPollMinutes()` 的兜底值与原生的 `INTERVAL_MS` 都从 15 分钟改成 5 分钟；面板留空保存也按 5 分钟算（与「没设过」同一口径）。原生注释里“每 15 分钟一轮”这类说法一并改掉 |

**验证**（无头 Chromium + 原生桩）：

| 断言 | 结果 |
| --- | --- |
| 返回回到面板 | 我的 → 查看合集 → 我的仓库 → 返回：落在 `#/profile` 且面板为 `show`，八行与原样一致；再返回：面板关掉、仍在 `#/profile` |
| 深一层 | 我的仓库 → 返回同样回到面板（层级更深的详情页也走同一条：只要回到「我的」就补开） |
| 最近动态 | 点它：面板栈顶是「最近动态 · me」，底下合集还在；返回一次回到「查看合集」，再返回才关面板 |
| 横向不弹层 | 从面板进「我的议题」后点底栏回「我的」：面板保持关闭（不因记忆值凭空弹出） |
| 通知页菜单 | 菜单六项：全部标为已读 / 清空已读 / 批量选择 / 刷新 / 只看未读 / **检测通知周期**；点它打开面板 |
| 默认值 | 面板输入框默认 `5`、placeholder `5`；改成 12 保存 → 存档 `notif_poll_min=12`、原生收到 12（`setNotifInterval`） |
| 冒烟 | 十个路由全渲染、0 JS 错误、无 `undefined`；包内前端 31 文件 0 问题 |

包信息：`com.githublite.app` 1.2.113 / 1002113，APK 1 241 928 字节，SHA-256 `62b3930b…3300695a0`，
SRC_SHA256 `fd2286f1…8f97d1c7`，源码包 7 439 918 字节。

# GitLite v1.2.112（通知认全类型、切换账号修好、合集面板先关再走、添加文件不弹键盘、清缓存不删收藏夹）

> 五条需求：通知接收范围对齐官方（含跑失败的 Actions）；修「切换账号」点不动；
> 查看合集面板点按钮后的返回；新建 Gist「添加文件」不自动唤起键盘；更新清除缓存。
> 版本号 1.2.112 / versionCode 1002112。

| 位置 | 改动 |
| --- | --- |
| 通知类型 | 原来只认议题 / PR / 发布 / 提交四种，其余一律画议题图标，第二行把英文原样 `CheckSuite` 打在界面上，点开还只弹「暂不支持打开该类型」。现在按官方 `subject.type` 全量映射九种（议题 / 拉取请求 / 讨论 / 提交 / 发布 / CheckSuite / WorkflowRun / 安全告警 / 邀请），各有图标与中文名，认不出的才退回铃铛并只写仓库名 |
| 通知打开 | 分流重写：议题 / PR 进站内页；**Actions 通知**（CheckSuite）先 `GET /actions/runs?head_sha=` 反查运行、直接进站内运行详情（日志 / 重新运行都在），查不到退到那次提交，取详情失败退到仓库 Actions 列表；发布按 `?tag=` 进站内发布页（标签名带斜杠不会被拆段）；讨论等站内没有页面的交内置浏览器；只有真没线索才提示暂不支持 |
| 原生通知栏 | `reasonText()` 补齐官方 reason：新增 `ci_activity`（「有工作流运行了」）、`security_alert`、`invitation`、`approval_requested`、`member_feature_requested`、`manual` —— 跑失败的工作流以前在通知栏里只写着「GitHub 通知」 |
| 切换账号 | 真 bug：「我的」页的「切换账号」/「登录自己的令牌」两行在 1.2.110 上移时把绑定落下了（绑定还挂在设置页 render 尾巴上，而设置页 HTML 早没这两个 id），点切换账号毫无反应。绑定搬回「我的」页 paint，设置页那两个死 `if` 删掉 |
| 切号后未读 | `Session._afterSwitch()` 清了页面缓存 / 接口缓存，却没重开顶栏未读轮询（切换 / 切换内置身份 / 删账号都不走 `setToken`），铃铛数字和定时器还指着上个账号 —— 补一次 `App.startNotifPoll()` |
| 查看合集面板 | 行改为表驱动（icon / 文案 / 去向一张表），每行**自己**先 close 再 `Router.go`，并在行上打 `__bound` 让全局 `data-p` 兜底委托跳过：面板在换页之前就消失，不再依赖 Router.render 里的 closeAllSheets 事后去收（中间隔着一次渲染）；「最近动态」同样先关合集再开，返回只关一层 |
| 新建 Gist | 「添加文件」末尾的 `focus()` 删掉。点它的人下一步往往先填文件名，自动聚焦正文会把软键盘顶起来，挡住刚加的那行和「创建」按钮 |
| 清除缓存 | `starlists_v1_*`（**用户自建的 Star 列表 / 收藏夹本体**，只在本地、接口拉不回来）漏在保留名单外，清一次缓存就整份删掉且无法恢复 —— 补进 `KEEP_PREFIX`；面板文案改成说清「登录状态、所有设置、自建收藏夹都保留」，顺手删掉被替换的死文案键 |

**验证**（无头 Chromium + 原生桩）：

| 断言 | 结果 |
| --- | --- |
| 通知类型 | 三条通知（Issue / PullRequest / CheckSuite）各带图标；第二行分别是「me/r · 议题」「me/r · 拉取请求」「me/r · **Actions**」，界面上不再出现英文类型名 |
| Actions 通知点开 | 点 CheckSuite 那条 → `GET /repos/me/r/check-suites/9` → 按 `head_sha` 查 `/actions/runs` → 落在 `#/me/r/actions/555`，运行详情正常渲染（CI / failure / 作业 build 3m0s / 重新运行），0 JS 错误 |
| 切换账号 | 我的页 `#logout` 存在且带 onclick，点它弹出「切换账号」面板；设置页 `data-s` 行只剩十项、不再有那两处死绑定 |
| 查看合集 | 开面板 `history.length` 不变；点「通知 / 我的议题 / 我的 Star / 我的仓库」→ 面板 class 立刻为空（无残留）、hash 到位；逐行 `handleBack()` 全部落回 `#/profile`，面板不复活；点「最近动态」→ 合集先关、动态面板接着开，返回一次关动态、仍在我的页 |
| 新建 Gist | 点「添加文件」后文本域数量 +1，`document.activeElement` 仍是 `BODY`（以前是最后那个 textarea） |
| 清除缓存 | 清后 `starlists_v1_me` 仍在（收藏夹保留）、`starlists_migrated_v1_me` 与 `notif_done_v1_me` 仍在、`gh_settings` 里的语言与上次页面仍在；`gqlists_mirror_v1_me` 与搜索历史按缓存清掉 |
| 冒烟 | 十个路由全渲染、0 JS 错误、无 `undefined`；包内前端 31 文件 0 问题 |

包信息：`com.githublite.app` 1.2.112 / 1002112，APK 1 240 908 字节，SHA-256 `1ca609d3…3e1e187ae7c5`，
SRC_SHA256 `b41a165e…f5450a0bb`，源码包 7 437 574 字节。

包信息：`com.githublite.app` 1.2.111 / 1002111，APK 1 237 532 字节，SHA-256 `80ef10bf…6b814f2`，
SRC_SHA256 `5a18c9db…28a80e5b`，源码包 7 430 412 字节。

# GitLite v1.2.110（底栏去掉通知，切换账号上移到配额下方）

> 两处位置调整，连带清掉一套跟着「通知」这一格走的未读角标。
> 版本号 1.2.110 / versionCode 1002110。

| 位置 | 改动 |
| --- | --- |
| 底栏 | 删掉「通知」这一格，剩 **首页 / 探索 / 搜索 / 我的** 四格；`#tab-badge` 元素与 `.badge` 样式一起删 |
| 通知入口 | 改走「我的 → 查看合集 → 通知」。`/notifications` 同时从 `TAB_ROOTS` 里退出（不再是标签根），所以进它时有返回箭头、返回一步回「我的」，不再是「replace 掉历史 → 按返回直接退出」 |
| 未读角标 | `App.updateBadge` / `App.refreshBadge` / `unreadFromLink` 与启动时的 2 分钟轮询整块删除（没有角标可画，留着只是每两分钟白问一次 `/notifications`）；四处调用点（标已读、清已读、移除通知、打开通知、切账号清场）一并清掉 |
| 启动页设置 | 选项里去掉「通知」（已经不是底栏标签）；老用户存着的 `startTab='notifications'` 有 `map[startTab]` 兜底，不会跳成 `#undefined` |
| 我的页 | 「切换账号」（含用内置令牌时的「登录自己的令牌」）从页面最底移到 **API 配额下方**，说明文字跟着上移；「关于」单独一组吊在最后 |

**验证**（无头 Chromium + 原生桩）：

| 断言 | 结果 |
| --- | --- |
| 底栏 | `data-tab` = home, explore, search, profile；文案 首页/探索/搜索/我的；`#tab-badge` 不存在 |
| 我的页顺序 | 编辑资料 \| 新建仓库 \| 新建 Gist \| 查看合集 \| 清除缓存 \| 设置 \| **API 配额 \| 切换账号** \| 关于；说明文字落在「切换账号」之后的同一组下方 |
| 通知页 | 从查看合集点进 → `#/notifications`、标题「通知」、返回箭头显示、底栏可见但无高亮格（与我的 Gist 一致）；`history.back()` → `#/profile` |
| 老配置 | `startTab` 不在表里时回落 `#/`，hash 无 `undefined` |
| 运行期 | 全程 0 个 JS 错误，界面无 `undefined`；包内前端 31 文件 0 问题 |

包信息：`com.githublite.app` 1.2.110 / 1002110，APK 1 231 440 字节，SHA-256 `9e3f2251…6de04365d5`，
SRC_SHA256 `57b549be…21874afd`，源码包 7 423 479 字节。

# GitLite v1.2.109（我的 Star 拆仓库 / Gist 两档，首页快捷列表收 Gist）

> 这一版把三处「Star 过但放不进来」的地方补上：我的 Star 多了 Gist 一档；
> 首页的「选择」面板改成拉完整的 Star 列表（两个接口都翻页到底）并且能勾 Gist；
> 首页那一节改叫「快捷列表」，去掉「全部」按钮，快捷按钮的文字改成居中。

| 位置 | 改动 |
| --- | --- |
| 我的 Star | 拆成 **仓库 / Gist** 两档（`.tabs`）。Gist 档走 `/gists/starred` 翻页（最多 5×100），点开才请求；切档只切面板，不写历史。别人的 Star 页不拆 —— 「别人 Star 的 Gist」GitHub 没有公开接口 |
| 首页「选择」 | 取数从「`/user/starred` 第一页」改成两路全量：`/user/starred`（10×100，带 `star+json` 拿 `starred_at`）+ `/gists/starred`（10×100）。Gist 那一路失败不影响挑仓库（令牌缺 gist 权限会 403） |
| 首页列表 | 勾选状态改用统一的 key（仓库 = 全名，Gist = `gist:<id>`）；保存时按类型分给 `snapRepo` / `snapGist`，渲染时仓库走 `repoRow`、Gist 走 `gistRow` |
| 共用行 | Gist 行抽成 `window.gistRow`，我的 Gist / 我 Star 的 Gist / 首页快捷列表三处共用一份 |
| 快捷列表 | 小节标题「我的仓库」→「快捷列表」，图标换成清单；右侧只留「选择」，「全部」按钮移除 |
| 快捷按钮 | 第一格那段文字改居中（`.hs-txt` 加 `text-align:center`，图标与箭头仍在两端） |
| 首页格子 | 「我的 Gist」与「我的 PR」互换位置，现在是 仓库 / Star / 议题 / Gist / PR / 组织 |
| 我的页 | 面板入口「管理我的 GitHub」改名「查看合集」（`me.manage`） |

**验证**（无头 Chromium + 原生桩，`_t108/`，五个场景）：

| 场景 | 结果 |
| --- | --- |
| 我的 Star | tabs = 仓库 / Gist；初始不请求 gist；点 Gist 后 `/gists/starred?per_page=100&page=1` 一次，出 2 行 `data-go=/gist/G1,/gist/G2`；本地筛「第二个」剩 1 行；切回仓库 2 行且 hash 不变 |
| 别人的 Star | 无 tab 条，仓库列表 2 行（不拆） |
| 首页 | 小节标题「快捷列表 2 选择」，`[data-go]` 的「全部」按钮已不在；行 = `/me/r` + `/gist/G1`；`.hs-txt` 计算值 `text-align: center`，标签中点 250.0 = 按钮中点 250.0；格子顺序 仓库/Star/议题/Gist/PR/组织 |
| 选择面板 | 标题「首页显示哪些项目」，条目 `me/r, me/r2, gist:G1, gist:G2`，Gist 行「a.py Gist 1 · 5 天前」；请求两条：`/user/starred?per_page=100&sort=updated&page=1`、`/gists/starred?per_page=100&page=1`；勾 Gist 完成后 `home_picks = ["gist:G1"]`，首页出 `/gist/G1` 行 |
| 回归 | 我的 Gist 列表仍 1 行；Gist 详情操作菜单九项齐全（复制单文件直链 / 复制克隆地址 / 修订历史 在浏览器打开 之上）；查看合集入口文案正确；全程无 `undefined` |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.109 / 1002109，APK 1 232 628 字节，SHA-256 `f3193d32…32063d737d`，
SRC_SHA256 `ea0d8b1f…6c024069b`，源码包 7 423 608 字节。

# GitLite v1.2.108（首页快捷按钮按链接类型分流：站内 / 下载 / 浏览器）

> 上一版快捷按钮一律丢给内置浏览器 —— 浏览器里没有令牌，私有仓库、私有 gist 打开就是 404。
> 这版按链接类型分流：GitHub 站内可渲染的直接进站内页（带登录态），
> Release 附件与源码包走下载器（带 Authorization），其余才交浏览器。
> 版本号 1.2.108 / versionCode 1002108。

| 位置 | 改动 |
| --- | --- |
| `openShortcut(hs)` | 新增，取 GhLink.parse 的结果分三路：`route` → `Router.go(path)`；`download` → `Native.downloadFile(url, name, { headers: authHeaders() })`；其余 → `window.openWeb(url, label)` |
| 判断来源 | 直接用 `window.GhLink.parse`（正文里点链接走的同一个解析器），不在首页另写一套正则 —— 否则同一条链接在首页和正文里去向会不一样 |
| 覆盖范围 | 仓库主页 / `tree` / `blob`（含 `raw.githubusercontent.com`，落成站内文件页）/ gist / 议题 / PR / 发布 / 提交 / Actions / 各 tab；`releases/download/…` 与 `codeload` 源码包走下载；App 没有的 GitHub 页（wiki、discussions、marketplace、设置…）与外部站点走浏览器 |
| 未改 | 长按改名 / 改链接面板、`home_shortcut` 存储与清缓存白名单 |

**验证**（无头 Chromium + 原生桩，逐条改 `home_shortcut` 再点一次按钮）：

| 输入链接 | 结果 |
| --- | --- |
| `github.com/lhj3432/Gitlite` | 站内 → `#/lhj3432/Gitlite` |
| `…/blob/main/README.md` | 站内 → `#/lhj3432/Gitlite/blob/README.md?ref=main` |
| `gist.github.com/lhj3432/abcdef…1234` | 站内 → `#/gist/abcdef…1234` |
| `…/releases/download/v1/app.apk` | 下载器收到 `app.apk` + 原始直链，路由不动 |
| `example.com/hello` | 内置浏览器收到 `https://example.com/hello` |
| `…/issues/12` | 站内 → `#/lhj3432/Gitlite/issues/12` |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.108 / 1002108，APK 1 229 904 字节，SHA-256 `835587af…4c80f06a8`，
SRC_SHA256 `91eced79…23db8c1a0`，源码包 7 419 415 字节。

# GitLite v1.2.107（首页第一格改可自定义快捷按钮、注册时间去图标单行）

> 两处：首页顶部卡片那格「头像 + 用户名」撤掉，换成一枚可自定义的快捷按钮
> （默认 GitLite → 本项目仓库，点开走内置浏览器，长按改名 / 改链接）；
> 「我的」页资料卡里注册时间去掉前面的时钟图标，改成单行省略。
> 版本号 1.2.107 / versionCode 1002107。

| 位置 | 改动 |
| --- | --- |
| 首页第一格 | 删掉 `头像 + 昵称 + @login` 那一行，换成 `<button id="homeshortcut">`：左侧链接图标、中间两行（名字 / 去掉协议的地址）、右侧箭头。点开 `window.openWeb`（内置浏览器）；长按 550ms 打开「修改快捷按钮」面板 |
| 自定义 | 存 `home_shortcut`（`{label, url}`），默认 `GitLite` / `https://github.com/lhj3432/Gitlite`；面板两个输入框（名称、链接）+「恢复默认」「保存」，链接只收 `http(s)://`，留空保存即回到默认值 |
| 清缓存 | `app.js` 的 `KEEP_KEYS` 增加 `home_shortcut` —— 它是用户自己填的，清缓存不许悄悄改回默认 |
| 长按与点击 | `mousedown/touchstart` 起 550ms 计时，长按后紧接的那次 click 被吞掉（否则松手就顺带把链接打开了） |
| 注册时间 | `加入于 YYYY-MM-DD` 去掉前面的时钟图标（这一列其它行都没有图标，只它顶一个反而把两行错开）；改 `display:block` + `nowrap` + 省略号，挤压时只会变省略号，不会多出一行把行距顶歪 |
| `i18n-strings.js` | 补 7 条英文（修改快捷按钮 / 名称 / 链接 / 恢复默认 / 已恢复默认 / 留空提示 / 链接格式提示） |

**验证**（无头 Chromium + 原生桩，31 个包内前端文件另由 `verify-apk-web.py` 核对）：

| 断言 | 结果 |
| --- | --- |
| 首页 | 卡片里 `头像=false`、`@me=false`；按钮文本 `GitLite github.com/lhj3432/Gitlite` |
| 长按 | 面板标题「修改快捷按钮」，输入框预填 `hslabel=GitLite`、`hsurl=https://github.com/lhj3432/Gitlite`，底栏「恢复默认 / 保存」 |
| 点击 | `openWeb` 收到 `https://github.com/lhj3432/Gitlite` |
| 我的页 | 注册时间显示 `加入于 2020-03-07`，无图标、单行 |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.107 / 1002107，APK 1 229 376 字节，SHA-256 `dc486699…84d34d0747`，
SRC_SHA256 `c1de1512…0c4a5500f`，源码包 7 417 978 字节。

# GitLite v1.2.106（资料卡统计重排 2+2+2+1、左侧信息行距拉齐）

> 统计顺序按口径重排：粉丝 / 关注、被 Fork / Star、仓库 / Gist，「收到 Star」独占一行居中；
> 左侧昵称、@账号、ID、注册时间改成竖排 8px 行距，跟右侧 32px 一行的统计不再一挤一松。
> 版本号 1.2.106 / versionCode 1002106。

| 位置 | 改动 |
| --- | --- |
| 统计顺序 | 换成 粉丝 / 关注 → **被 Fork** / Star → 仓库 / Gist；`收到 Star` 从列里挪出来，独占第四行并居中。它是「别人给了多少」，跟仓库/关注这类「我有多少」不是一类 |
| 跨行实现 | 前三行仍是 `display:contents` 把标签和数字交给 4 列网格（保证左右两条竖线对齐）；`收到 Star` 那格改成真盒子（`display:flex` + `grid-column: 1 / -1` + `justify-content:center`），所以 `:not(.full)` 排除它 |
| 列间距 | 原先把「第 3 个网格项」当第二列来挪，加类 `.c1` / `.c2` 后改为 `.c2 > *` 定向 14px，换顺序也不会错位 |
| 左侧行距 | `.profile-top > .grow` 改竖排 flex（`gap:8px`、`align-items:flex-start`、`justify-content:center`）：昵称 20px、@账号 15px、ID 与注册时间 12px 四种字号原来挤在一起；`.profile-id` / `.profile-joined` 原来的 `margin-top` 归零交给 gap。`@login` 补省略号，组织长名不会顶出卡片 |
| 未改 | 三个统计 id（`#gotstars` / `#gotforks` / `#starcount`）与回填逻辑、链接指向；看别人主页的大格子（`.stat-row`）不动 |

**验证**（无头 Chromium + 原生桩，31 个包内前端文件另由 `verify-apk-web.py` 核对）：

| 断言 | 结果 |
| --- | --- |
| 顺序 | `粉丝2 关注1 / 被 Fork— Star0 / 仓库5 Gist4 / 收到 Star—` |
| 居中 | 统计块 351–473，「收到 Star」内容 380–444，内容中心 412 = 块中心 412 |
| 行高 | 四行顶端 77 / 113 / 148 / 184，每行 32px；整块 138px |
| 左侧 | 名字块 232px 未省略；`@login` 单行省略 |
| 别人主页 | 同一套行距，头部无错位，tab 与「已关注」正常 |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.106 / 1002106，APK 1 227 460 字节，SHA-256 `3026e3e0…152e27e2`，
SRC_SHA256 `ea768561…f04b90371`，源码包 7 415 147 字节。

# GitLite v1.2.105（资料卡统计块行高自适应，一行约 32px 好点）

> 上一版把统计挤在 16px 一行的行高里，七项四行叠着不好点。这版给每格上下各加 6px 内边距、
> 行间距 4px：一行约 32px，整块 138px。行高跟着字号走，不写死像素。
> 版本号 1.2.105 / versionCode 1002105。

| 位置 | 改动 |
| --- | --- |
| `.stat-grid` | `row-gap: 1px → 4px` |
| 格子内边距 | `.stat-grid > a > span, .stat-grid > span > span, .stat-grid b { padding: 6px 0 }`。因为格子是 `display:contents`，加在 `<a>` 上不起作用 —— 能撑开行的只有里面的标签与数字，所以两处都加 |
| 未改 | 4 列结构、标签/数字的对齐方向、字号颜色、统计 id 与回填逻辑；行高不用固定 `height`，换字号或英文界面自动跟着变 |

**验证**（无头 Chromium + 原生桩，31 个包内前端文件另由 `verify-apk-web.py` 核对）：

| 断言 | 结果 |
| --- | --- |
| 行高 | 每行内容盒 31~32px（`仓库@79-104` 那类矩形逐行等差：77 / 109 / 140 / 172） |
| 整块 | 统计块 138px（上一版 81px），卡片随之高 18px，左右两栏仍单行、名字未省略 |
| 宽度 | 统计 103px 不变（只加纵向内边距），360dp 上仍不会换行 |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.105 / 1002105，APK 1 226 952 字节，SHA-256 `ba518fac…d0a86c5c`，
SRC_SHA256 `bb967e12…9c1d795`，源码包 7 413 796 字节。

# GitLite v1.2.104（资料卡：统计标签统一字号、三块固定一行、补注册时间）

> 继续收资料卡：七项统计的标签字号/颜色原来漏了静态那两格（收到 Star / 被 Fork），
> 现在统一；头像 | 名字 | 统计三块固定在一行，只让名字块伸缩，统计不再整块换行；
> 名字块末尾补「加入于 YYYY-MM-DD」。版本号 1.2.104 / versionCode 1002104。

| 位置 | 改动 |
| --- | --- |
| `.stat-grid` 标签样式 | 选择器从 `.stat-grid > a > span` 扩成 `.stat-grid > a > span, .stat-grid > span > span`。收到 Star / 被 Fork 没有链接、包在 `<span>` 里，之前漏在样式外，字号跟着正文 14px，跟旁边 11px 的对不齐 |
| `.profile-top` | 去掉上一版加的 `flex-wrap: wrap` 与名字块 `min-width: 8em`；头像与统计块 `flex: none`，名字块 `min-width: 0`（`.grow` 自带）自己收省略号。窄屏上宁可名字短一截，也不让统计整块掉到下一行 |
| 注册时间 | 名字块末尾（ID 下面）新增 `.profile-joined`：「时钟图标 + 加入于 + `U.date(created_at)`」→ `加入于 2020-03-07`。用块级 flex 而不是 inline-flex，否则会跟 ID 那枚行内元素挤在同一行 |
| 未改 | `#gotstars` / `#gotforks` / `#starcount` 三个 id、href、回填逻辑；看别人主页的资料卡（`.stat-row` 那套大格子）保持原样 |

**验证**（无头 Chromium + 原生桩，31 个包内前端文件另由 `verify-apk-web.py` 核对）：

| 断言 | 结果 |
| --- | --- |
| 标签样式 | 七个标签计算字号全是 `11px`，颜色取值只有一种 |
| 单行 | 卡片 446px：头像 64、名字块 251、统计 103，名字未触发省略号；按 360dp 折算（内容区 308）名字仍有 113px，统计 103px 固定，不会换行 |
| 注册时间 | `加入于 2020-03-07`（stub `created_at: 2020-03-07T10:00:00Z`） |
| 内容顺序 | `仓库5 粉丝2 收到 Star— 关注1 被 Fork— Star0 Gist4` |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.104 / 1002104，APK 1 226 804 字节，SHA-256 `e7e40545…8cde0a113`，
SRC_SHA256 `0b1ab952…2c453090`，源码包 7 413 093 字节。

# GitLite v1.2.103（资料卡统计改「标签 数字」两列对齐、卡面换成首页同款圆角卡片）

> 接着上一版再调两处观感：资料卡里的统计从「数字 标签」改成「标签 数字」，四列各自对齐；
> 卡面本身从满宽平铺改成跟首页顶部同一套圆角卡片。版本号 1.2.103 / versionCode 1002103。

| 位置 | 改动 |
| --- | --- |
| `.profile-head` | 改成卡片：`border:1px solid var(--border)` + `border-radius: var(--radius)` + `margin: 8px 12px 12px` + `overflow:hidden`，去掉原来的 `border-bottom`。它不在 `.page` 容器里（页面自己拼 headHtml），所以上边距自己给 8px。看自己（`P.profile`）与看别人（`P.user`）两处共用这条样式，一起变 |
| `.stat-grid` | 改成 4 列网格 + 子元素 `display:contents`：每格（`<a>`/`<span>`）不生成盒子，里面的「标签」「数字」直接成为网格项，于是第 1/3 列是所有标签（右对齐成一列）、第 2/4 列是所有数字（左对齐成一列）。要是让每格自己 justify，标签右边缘会随「5」和「—」的宽度左右跳 |
| 统计 markup | 七项改成「`<span>标签</span><b>数字</b>`」，顺序与网页端一致（仓库 5 / 粉丝 2 …）；`#gotstars` / `#gotforks` / `#starcount` 三个 id 与 href 不变，回填逻辑没动 |
| 细节 | 第二对（第 3 个网格项起）`padding-left:14px`，否则两组粘成一片；按下反馈落在子元素上（`a:active b, a:active span { opacity:.6 }`），因为格子已经没有自己的盒子 |

**验证**（无头 Chromium + 原生桩，31 个包内前端文件另由 `verify-apk-web.py` 核对）：

| 断言 | 结果 |
| --- | --- |
| 我的页 | 卡面圆角描边、左右各留 12px；统计两列读作「仓库 5 / 粉丝 2」「收到 Star — / 关注 1」「被 Fork — / Star 0」「Gist 4」；标签右边缘与数字左边缘各自成一条竖线 |
| 别人主页 | 同一张卡同样圆角；下方 tab 条与「已关注」按钮不受影响 |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.103 / 1002103，APK 1 226 332 字节，SHA-256 `0879d58c…0d5f3b`，
SRC_SHA256 `9ca3e2eb…dad294b`，源码包 7 411 693 字节。

# GitLite v1.2.102（Gist 菜单改名归位、Gist 计数、Pages 构建列表不压字、资料卡统计右移）

> 四件小事：Gist 操作菜单两个名字改成「复制克隆地址 / 复制单文件直链」，「修订历史」挪到
> 「在浏览器打开」上面；Gist 计数改成公开 + 私密之和；GitHub Pages 面板里长提交说明不再压住「N 天前」；
> 「我的」页七项统计从两整行挪到头像与用户名右侧。版本号 1.2.102 / versionCode 1002102。

| 位置 | 改动 |
| --- | --- |
| `gistMenu` | `复制直链` → **`复制单文件直链`**（`copyGistRaw` 的 toast 同步改成「已复制单文件直链」），`克隆地址` → **`复制克隆地址`**；`修订历史` 从第一组挪到第二组，紧跟 `在浏览器打开` 之前 |
| `gistCount(u)` | 新增，放在 `repoCount` 旁：`(public_gists \|\| 0) + (private_gists \|\| 0)`。以前只数 `public_gists`，只放 secret gist 的账号在「我的」页显示 0，但列表里明明有；`private_gists` 只有 `/user` 会给，别人主页拿到 0，所以同一函数对两边都成立 |
| `P.user` / `P.profile` | 两处 `U.num(u.public_gists \|\| 0)` 换成 `gistCount(u)` |
| `RepoTools.pages` 构建列表 | 构建行改 `gap:8px`，说明列 `min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap`，状态与时间 `flex:none`，去掉原来的 `margin-left:8px`。原因：长提交说明靠 `flex:1` 但 `min-width:auto`，会溢出压住右边的「N 天前」 |
| 「我的」页资料卡 | 七项统计（仓库 / 粉丝 / 收到 Star / 关注 / 被 Fork / Star / Gist）从两整行 `.stat-row` 挪进 `.profile-top` 右侧的 `.stat-grid`：两列网格，每格「数字 + 标签」横排右对齐；数字给 `min-width:2ch` 靠右，免得「5」和「—」宽度不同让标签左右跳。`.profile-top` 加 `flex-wrap`＋名字块 `min-width:8em`，极窄屏下宁肯统计换到下一行也不把名字挤成省略号。三个 id（`#gotstars` / `#gotforks` / `#starcount`）与链接保持不变，回填逻辑没动 |
| `i18n-strings.js` | 补 `复制克隆地址` / `复制单文件直链` / `已复制单文件直链` 三条英文；删死键 `复制直链` / `已复制直链` / `多文件 Gist`；全表扫描 0 死键（1462 条） |

**验证**（无头 Chromium + 原生桩，31 个包内前端文件另由 `verify-apk-web.py` 核对）：

| 断言 | 结果 |
| --- | --- |
| Gist 菜单 | `编辑 / 删除 / Star / 下载 ZIP / 复制嵌入代码 / 复制克隆地址 / 复制单文件直链 / 修订历史 / 在浏览器打开 / 分享`，修订历史在「在浏览器打开」之上 |
| Gist 计数 | stub 账号 `public_gists:0` + `private_gists:4` → 资料卡显示 `4 Gist`（旧代码为 0） |
| 资料卡布局 | `.profile-top` 子元素 `avatar / grow / stat-grid`；七项文本 `5仓库 2粉丝 —收到 Star 1关注 —被 Fork 0Star 4Gist`；统计块 right=441 在卡片 right=486 内 |
| Pages 构建行 | 长说明行实测三格矩形 `48→377` / `385→410` / `418→452`，**无重叠**；短说明行同样通过 |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.102 / 1002102，APK 1 225 996 字节，SHA-256 `c4a7d328…25a9a6674`，
SRC_SHA256 `f16dea87…cb71c5cb8`，源码包 7 410 453 字节。

# GitLite v1.2.101（Gist 对齐网页端：多文件编辑、大文件、评论、Fork / ZIP / 嵌入、修订历史）

> 应用内的 Gist 以前只算「能看单文件」，这版对齐网页端：多文件编辑（含删除）、大文件正文补齐、
> 列表分页、评论可写、菜单补 Fork / 下载 ZIP / 复制嵌入代码，并新增「修订历史」（只列版本 + 看某版全文，
> **不做逐行对比** —— GitHub 本来就没有 gist 的 diff 接口）。版本号 1.2.101 / versionCode 1002101。

| 位置 | 改动 |
| --- | --- |
| `fillGistFiles(g)` | 新增。>1MB 的文件 Github 只回 `content:""` / `truncated:true` / `raw_url`，以前详情与编辑器直接读 `content`：**大文件永远空白，编辑器里一保存还把服务端内容覆盖成空**。现在按 `raw_url` 用 `API.text` 补取（`buildUrl` 对绝对地址原样放行），只补被截断的那几个 |
| `gistEditor` | 重写为多文件编辑器：`files` 语义按官方来 —— 新增 `{name:{content}}`、改名 `{new:{filename:old,content}}`、**删除 `{name:null}`**、没改的文件整段省略；可见性只在新建时可选（PATCH 不接受该字段），编辑时显示为只读 chip 而不是摆设段控；每行独立文件名 + 内容框，增删前先把输入框里的字收回内存，重画不丢内容 |
| `editGist` / `editGistById` | 不再「多文件就弹一句只改第一个」：全部文件一起进编辑器；`hint` 里的文件若还是 truncated 状态则先补齐再开，避免空内容覆盖 |
| `gistList` | `per_page:100` 单页改 `API.paged` 翻 5 页（500 个），每到手一页先画一页 |
| Gist 详情 | 大文件补齐后渲染；评论从只读改为可写（「写评论」→ `POST /gists/:id/comments`，发完清缓存重画）；底部新增「修订历史」按钮 |
| `gistMenu` | 补三项：**Fork 到我的 Gist**（`POST /gists/:id/forks`，成功后跳到新的那份）、**下载 ZIP**（GitHub 无 REST，走 `gist.github.com/:id/download` + 内置下载器）、**复制嵌入代码**（`<script src="…/:user/:id.js">`） |
| `gistRevisions` / `gistRevisionView` | 新增。`/gists/:id/commits` 列版本（SHA、时间、`+增 −删`），点进去用 `/gists/:id/:sha` 看那一版全文（同样补齐大文件）。**只做这两级，不做 diff** |
| 详情校验 | `typeof [] === 'object'` 会把空数组放过去，后面字段全是 undefined；补 `!g.id` 判定 |
| `i18n-strings.js` | 补 31 条新文案的英文；清 8 条死键（旧多文件提示、`内容不能为空`、头像上传整句、fork 片段等） |

**验证**（无头 Chromium + 原生桩，31 个包内前端文件另由 `verify-apk-web.py` 核对）：

| 断言 | 结果 |
| --- | --- |
| 列表 | 2 行；请求 `GET /gists?per_page=100&page=1`，无下一页时不再请求 |
| 大文件 | `big.json`（stub：`truncated:true` + `raw_url`）正文取到 `LARGE-CONTENT-OF-BIG-FILE`，非空 |
| 新建载荷 | `{"description":"","files":{"one.py":{"content":"A"},"two.js":{"content":"B"}},"public":true}` |
| 改名载荷 | `{"description":"演示用 Gist","files":{"renamed.py":{"filename":"a.py","content":"print(2)\n"}}}` —— 未改动的 `big.json` 没进请求 |
| 删除载荷 | `{"description":"演示用 Gist","files":{"a.py":null}}`；只剩一个文件时不再显示删除按钮 |
| 评论 | 面板输入 → `POST /gists/G1/comments body={"body":"来自 App 的评论"}` |
| 修订历史 | 2 个版本（`abcdef1 3 天前 · +2 −1` / `1234567 4 天前 · +2 −0`），点进去标题 `版本 abcdef1`、正文为该版全文 |
| 菜单 | 自己的 Gist：Edit / Delete / Revision history / Star / Download ZIP / Copy embed code / Clone URL / Copy raw link / Open in browser / Share；别人的把 Edit/Delete 换成 **Fork to my gists** |
| 包内前端 | 核对 31 个文件，0 个有问题 |

包信息：`com.githublite.app` 1.2.101 / 1002101，APK 1 224 952 字节，SHA-256 `cdad2d98…362b9e79`，
SRC_SHA256 `1c5831bb…5289a17b`，源码包 7 405 676 字节。

# GitLite v1.2.100（资料卡补「收到 Star / 被 Fork」，数据概览整页删除）

> 四件事：面板里那条「我的拉取请求」按用户口径改叫「我的 PR」；资料卡加两项聚合数字并修仓库计数；
> 首页那段铅笔按钮撤掉；「数据概览」整页（含 Star 总数趋势）删除。版本号 1.2.100 / versionCode 1002100。

| 位置 | 改动 |
| --- | --- |
| 管理我的 GitHub 面板 | 那条 `/pulls/mine` 的入口确实一直在（`setRow('git-pull-request', …)`），只是文案叫「我的拉取请求」；按用户口径改成 **「我的 PR」/ "My PRs"**，与首页那格同名 |
| 我的页资料卡 | 统计拆成两行：第一行 **仓库 / 收到 Star / 被 Fork**，第二行 粉丝 / 关注 / Star / Gist。七项挤一行会把中文标签压成两行 |
| 收到 Star / 被 Fork | 新增 `repoStarsForks(login)`：GraphQL 按页累加自己名下仓库的 `stargazerCount`、`forkCount`（`ownerAffiliations:OWNER`、`isFork:false`，与个人页口径一致），最多 5 页（500 个仓库）；失败就是「—」，不写假的 0 |
| 仓库计数 | 原来只数 `public_repos`，私有仓库全漏。新增 `repoCount(u) = public_repos + total_private_repos`（`/user` 才带后者），我的页与别人主页共用 |
| 首页 | 撤掉上一版那个铅笔按钮（编辑资料入口），资料行回到「头像 + 名字 + @login」；随之作废的 `window.editProfileSheet` 导出也删了 |
| 数据概览 | `page-stats.js` 整文件删除（365 行：环形图、语言分布、**Star 总数趋势**、每日快照 `stats_snap`）、`index.html` 引用、`app.js` 的 `case 'stats'` 与 `RESERVED` 里的 `'stats'`、面板里的「数据概览」行、`i18n.js` 的 `me.overview`。`i18n-strings.js` 清掉 15 条只服务这一页的死键 |
| 文案口径 | 上一版删掉「更换头像」行后，`i18n-strings.js` 里「需网页端」成了死键，一并删除 |

注意：`#/stats` 这条路由随之消失，旧书签会落到「用户 stats」的 404 页（不再有数据概览）。

**验证**（无头 Chromium + 原生桩）：

| 断言 | 结果 |
| --- | --- |
| 首页用户行 | 只有头像 + 名字 + `@me`，无按钮；顶栏只有 `Downloads`、翻译开关 |
| 统计行 | 2 行；`row1 = 5 Repositories / 120 Stars received / 7 Forked by`（stub 给 `public_repos=3`、`total_private_repos=2`，两个仓库 100+20 star、4+3 fork），`row2 = 2 Followers / 1 Following / 12 Star / 4 Gist` |
| 管理面板 | 8 行：Repositories / Stars / Issues / **My PRs** / Gists / Organizations / Notifications / Recent activity（数据概览已不在） |
| 点「我的 PR」 | hash→`#/pulls/mine`，标题 `My pull requests` |
| 包内前端 | 核对 31 个文件（少一个 page-stats.js），0 个有问题 |

包信息：`com.githublite.app` 1.2.100 / 1002100，APK 1 220 460 字节，SHA-256 `7b1afb43…4cef54`，
SRC_SHA256 `2a5f127a…23787115`，源码包 7 401 209 字节。

# GitLite v1.2.99（下载图标长按直达通道管理，我的页九项收进一个面板）

> 四件小事一起做：下载图标长按；首页那一行的「›」换成编辑资料；我的页加「新建 Gist」、
> 去掉「更换头像」、把「我的仓库…最近动态」九项收进「管理我的 GitHub」面板。
> 版本号 1.2.99 / versionCode 1002099。

| 位置 | 改动 |
| --- | --- |
| 右上角下载图标 | 单击仍是下载列表；**长按直接开「下载通道管理」**（`UI.bindLongPress`，500ms）。长按松手会顺带合成一次 click，用 `bindLongPress` 返回的 `wasLong()` 把它吞掉，否则面板刚开就被下载列表页顶掉 |
| 首页资料卡右端 | 原来是「›」→ 我的主页（与底部「我的」tab 完全重复）→ 换成铅笔按钮，直接开**编辑资料面板** |
| 我的页 · 编辑资料 | 面板复用 `page-user.js` 里那一份，导出为 `window.editProfileSheet`，首页传自己的 repaint（`Router.render()`）；两处不再各写一套表单 |
| 我的页 · 新建 Gist | 「新建仓库」下方新增「新建 Gist」，调用现有 `newGist()`（与我的 Gist 列表页浮动按钮同一张 `gistEditor` 面板） |
| 我的页 · 去掉更换头像 | 整行与它的确认框一起删（编辑资料面板里本来就有「头像 → 去修改」），`i18n.js` 删除随之作废的 `me.avatar` / `me.avatarWeb`，`i18n-strings.js` 删除只剩这一处引用的「打开上传页」 |
| 我的页 · 九项收纳 | 「我的仓库 / 我的 Star / 我的议题 / 我的拉取请求 / 我的 Gist / 我的组织 / 通知 / 数据概览 / 最近动态」从页面上收进「管理我的 GitHub」面板，入口按钮在新建 Gist 下方；页面只剩「编辑资料 / 新建仓库 / 新建 Gist / 管理我的 GitHub」四行，设置那一组回到第一屏 |

**返回逻辑**（这块是唯一需要小心的地方）：

| 场景 | 行为 |
| --- | --- |
| 面板开着时按返回 | `UI.sheet` 不写历史，`handleBack` 第 2 步 `closeSheet()` → 落在「我的」页 |
| 点面板里某一行 | 行带 `data-p`，走全局委托 `Router.go`（压一层历史）；`Router.render` 开头 `closeAllSheets()`，进目标页时面板自动消失 |
| 从目标页按返回 | `history.back()` → 回「我的」页，**面板不会弹回来** |
| 「最近动态」 | 它自己也是一张面板，所以先 `close()` 再开，避免返回键要多按一次才关得掉管理面板 |

**验证**（无头 Chromium + 原生桩，520×900）：

| 断言 | 结果 |
| --- | --- |
| 首页 | `#tome` 不存在，`#editme` 存在；点它 → 面板标题 `Edit profile`，内有 `#ep_name` |
| 我的页行 | `editprofile, newrepo, newgist, managegh, clearcache, /settings, myquota, myabout`；`#editavatar`、`#myevents` 均不存在 |
| 新建 Gist | 面板标题 `New Gist`，有文件名输入框 |
| 管理面板 | 标题 `Manage My GitHub`，九行齐全（首行 `data-p=/me?tab=repos`） |
| 面板内点行 | hash→`#/me?tab=repos`，面板 none，`canGoBack()=true` |
| 再按返回 | hash→`#/profile`，面板 none |
| 下载图标长按 | hash 仍 `#/`，面板 `Download channels`（随后的 click 被吞） |
| 下载图标单击 | hash→`#/downloads`，无面板 |

包内前端 32 文件 0 问题。

包信息：`com.githublite.app` 1.2.99 / 1002099，APK 1 226 269 字节，SHA-256 `1c9bd4c9…a6fc3737`，
SRC_SHA256 `9d239e01…05e89567`，源码包 7 405 837 字节。

# GitLite v1.2.98（顶栏菜单收掉一处，资料卡多一个复制主页地址）

> 「我的仓库 / 我的 Star / 我的组织 / 我的粉丝 / 我的关注」右上角那个「⋮」连同它背后的功能整块删除；
> 用户名右边补一个「复制主页地址」小按钮。版本号 1.2.98 / versionCode 1002098。

| 位置 | 改动 |
| --- | --- |
| 我的仓库 / Star / 组织 / 粉丝 / 关注（`P.user` 名下档） | 删掉 `App.setActions([{icon:'kebab-horizontal', …}])` 整段：菜单里的「在浏览器打开 / 分享主页 / 复制主页链接」以及我名下才插的「编辑资料（网页端）」一起消失。原来这两个按钮是「kebab 在左、下载图标在右」，现在只剩下载图标。编辑资料仍有入口（我的页资料卡下的 `#editprofile`），复制链接改由新按钮承担 |
| 用户 / 组织资料卡（别人主页 `P.user`、我的页 `P.profile`） | 用户名右侧加「复制主页地址」按钮，点一下复制 `u.html_url`（缺省拼 `https://github.com/<login>`） |
| 死代码清理 | 两处资料卡原来各写一遍「点 ID 复制」的 onclick（`#uid` / `#myuid` 两套 id）—— 合并成 `nameCell( ) / idChip( ) / bindCopyBits( )` 三个小零件，两页共用一份；`i18n-strings.js` 删掉随之变成死键的「分享主页 / 复制主页链接 / 编辑资料（网页端）」三条英文映射，新增「复制主页地址 / 已复制主页地址」 |

样式：`.profile-name` 改 `display:flex; gap:6px`，名字走 `.pn-text`（`min-width:0` + 省略号），
按钮 `flex:none` 固定 22×22 —— 名字再长也是名字缩、按钮留在行尾，不会被挤到下一行或被裁掉。

**验证**（无头 Chromium + 原生桩，520×900）：

| 断言 | 结果 |
| --- | --- |
| 我的页顶栏 | `Downloads{icon-btn dl-action}` —— 只剩下载图标，无 ⋮ |
| 我的仓库（isMe 档）顶栏 | `Downloads` + `Enable translation`，`[aria-label="操作"]` 不存在 |
| 别人主页顶栏 | 同上，无 ⋮ |
| 资料卡结构 | `.profile-name > .pn-text + button.pn-copy[data-copy-url="https://github.com/me"]`，ID 位仍是 `[data-copy-id="987654321"]` |
| 长名字 | 18 字标题下 `.pn-text` 被压到 356px（原宽 360）出省略号，按钮 22×22 贴在行右缘（right=476=行右缘） |
| 点按钮 | toast `Profile URL copied` |

包内前端 32 文件 0 问题。

包信息：`com.githublite.app` 1.2.98 / 1002098，APK 1 225 293 字节，SHA-256 `ae7d93d5…5292240e`，
SRC_SHA256 `972880c3…4aeec2f`，源码包 7 403 626 字节。

# GitLite v1.2.97（清缓存：不再误删下载设置，网页缓存真的能清掉）

> 「检查清除缓存功能」查出来的四处问题一次修完。版本号 1.2.97 / versionCode 1002097。

| 问题 | 原来 | 现在 |
| --- | --- | --- |
| 下载设置被当缓存删掉 | 原生把下载目录名 `dl_root_name`、慢阈值 `dl_slow_bps`、保护比例 `dl_keep_ratio`、测速样本地址 `ch_probe_url`、SAF 目录授权 `dl_tree_uri`/`dl_tree_label`、「下载建议别再提示」`dl_advice_off` 都写进 `hub_prefs`；白名单由前端给，前端不认识这些键 → 清一次缓存全被删，表现为下载目录莫名回到 `Download/GitLite`、下载设置面板数字跳回默认、要重新授权文件夹 | `prunePrefs` 内置 `NATIVE_KEEP` 兜住这 7 个键，设置永远留着 |
| 「网页缓存」清不掉 | 账上把 `app_webview` 整坨（含 Local Storage）算成可清理，实际只调了 `clearCache(true)` 清 HTTP 缓存，Code Cache / GPUCache 里几 MB 没人动 → 清完「可清理」还剩 8 MB 级 | `cacheStats` 新增 `webviewCache`（`Cache` / `Code Cache` / `GPUCache` / `HTTP Cache` 四类目录），`clearCacheDeep` 先按目录删内容、再让 WebView 收内存缓存，字节数计入释放量 |
| 账目口径不一致 | 「网页缓存与本地存储」一行，Local Storage / IndexedDB 混在可清理里，清不掉却算进「可清理」 | 拆成「网页缓存」（可清理）与「设置与本地存储（会保留）」两行；`可清理 = 总量 −（prefs + 网页存储）` |
| 文案与勾选项矛盾 | 正文写「活动分类勾选也算设置」（会保留），下面又有「同时清除勾选设置」；而且没勾也会把这一行收掉 | 正文改成「除下面那一项勾选设置外，登录状态与所有设置都会保留」；只有真勾了才收起那一行 |

另外校准 `clearAllData` 的注释：`lastPath`（上次停留页）与 `lastUser` 走 `Store.set`，存在 `gh_settings` 里，
属于保留项（原来的注释把它们列在「清掉」里，与实现不符）。

**验证**（无头 Chromium + 原生桩，两种模式各跑一遍）：

| 断言 | 结果 |
| --- | --- |
| 明细行 | `网页缓存 6.7 MB / 图片与临时文件 3.8 MB / 安装包副本 1.1 MB / 下载残留 293 KB / 通道测速缓存 20 KB / 设置与本地存储（会保留）1.9 MB` |
| 合计 | 可清理 11.9 MB，保留 1.9 MB（= prefs 40 KB + 网页存储 2.0 MB） |
| 清完 | 可清理 0 B，toast「已清除 11.9 MB」 |
| 默认（未勾） | `home_picks` / `explore_cats` 原样，勾选设置那一行留着 |
| 勾选后 | `home_picks=[]`、`explore_cats=[]`，那一行收起；`gh_tr_deepl_key`、`gh_lang`、`explore_days`、`notif_done_v1_*`、`starlists_migrated_v1_*` 全留，`gh_search_hist`、`stats_snapshot`、Star 镜像全清 |

包内前端 32 文件 0 问题。

包信息：`com.githublite.app` 1.2.97 / 1002097，APK 1 224 969 字节，SHA-256 `d968d9bf…df08c2ec`，
SRC_SHA256 `9d49ab84…03729c1e`，源码包 7 401 049 字节。

# GitLite v1.2.96（搜索框的框线铺到最外层）

> 上一版清除按钮进了框内，但内边距还留在槽上（`8px 12px`），框线外面套着一层空气。
> 这版把内边距从槽移到 input 自己身上。版本号 1.2.96 / versionCode 1002096。

| 项 | 上一版 | 现在 |
| --- | --- | --- |
| 槽 `.search-input` | `padding: 8px 12px` | `padding: 0`（+ `overflow: hidden` 切干净圆角），框线铺满整块宽度 |
| input | `padding: 0` | `padding: 9px 12px` + `align-self: stretch`，右侧 30px 留给清除按钮 |
| glass 主题 | 槽 `padding: 10px 12px` | 槽 `0`，input `11px 12px` |

实测（500px 视口）：搜索页与「我的 Star」面板的槽都变成 `16..484`，左右各比上一版多 12px，
框线顶到可用区域两端；`slotPad=0`、`padL=12`、`padR=30`、清除按钮右边缘仍在槽内。

**验证**：无头 Chromium 截两张图确认框线铺满、文字不贴边、✕ 在框内右侧。包内前端 32 文件 0 问题。

包信息：`com.githublite.app` 1.2.96 / 1002096，APK 1 224 065 字节，SHA-256 `b95178b8…203ad5e1`，
SRC_SHA256 `36adf758…a8da6ee0`，源码包 7 399 398 字节。

# GitLite v1.2.95（搜索框去掉左边放大镜，清除按钮挪进框里）

> 六处搜索框都出自 `UI.searchBox`，改一处全变：搜索页、我的仓库、我的 Star、分支选择、
> 议题/Gist 面板内置搜索、首页「选择仓库」。版本号 1.2.95 / versionCode 1002095。

| 改动 | 说明 |
| --- | --- |
| 去图标 | 左侧放大镜移除；收藏夹命名框那个铅笔图标一起去掉（它同样顶在输入框左边、锁住起始位置） |
| 清除按钮 | 绝对定位到输入框内部右侧，有内容才出现，不再单独占一格宽度 |
| 内边距 | 槽给 12px，输入框自己 `padding:0`；有清除按钮时右侧留 30px，文字不会钻到按钮底下 |
| 参数清理 | `searchBox` 的 `icon`、`size` 参数删掉，已无消费者 |
| glass 主题 | `html[data-nav="glass"] .input` 也设 `padding` 且写在后面，会把内边距盖回去 —— 补两条更具体的规则压住 |

**验证**（无头 Chromium）：搜索页槽内 `svg=1`（只剩清除按钮的叉）、输入框左边界距槽左 12px；
输入后清除按钮可见且右边缘在槽内（408 < 414），`padding-right=30px`；仓库列表与面板内置搜索同样；
截图确认无放大镜、✕ 在右端、右侧「搜索」按钮不被挤压。包内前端 32 文件 0 问题。

包信息：`com.githublite.app` 1.2.95 / 1002095，APK 1 224 069 字节，SHA-256 `17a65cf2…aa8ca4a`，
SRC_SHA256 `ee4fe8b2…391d7c`，源码包 7 398 993 字节。

# GitLite v1.2.94（首页「选择仓库」面板加了筛选框）

> 首页那张「我挑的仓库」卡片点「选择」，拉的是 Star 列表。Star 多的账号几百条，
> 一屏十几个，找某个仓库只能一路往下翻。版本号 1.2.94 / versionCode 1002094。

## 1. 面板顶部一行筛选框

| 位置 | 行为 |
| --- | --- |
| 面板顶部 | 放大镜 + 输入 + 清除（`UI.searchBox`），输入即过滤，纯本地筛，不再发请求 |
| 过滤范围 | 仓库全名 `owner/repo`，忽略大小写 |
| 零命中 | 一句「没有匹配的仓库」，清空关键词即恢复 |
| 勾选 | 只重画被点的那一行，不重画整块 body —— 否则顶上的关键词会被一起清掉；重画后按当前关键词补一次显隐 |

## 2. 顺带扩了一个共用件

`UI.filterRows(box, kw, tip, sel)` 增加第四个参数：可以不按 `.list .list-row` 筛。
这里的勾选行是 `.opt[data-full]`，样式不同但筛选逻辑一模一样 —— 不该再复制一份。

**验证**（无头 Chromium + 桩接口，Star 列表返回 3 条）：3 行全显示、清除按钮默认隐藏；
输 `beta` → 1 行；输 `zzz` → 0 行 + 提示；点清除 → 3 行复原、值清空；点某行 → 勾上且行数不变；
筛「gam」后再点勾选，关键词仍在、只剩 1 行；点「完成」后 `home_picks` 落盘 `me/alpha,me/gamma`。
包内前端 32 文件 0 问题。

包信息：`com.githublite.app` 1.2.94 / 1002094，APK 1 223 637 字节，SHA-256 `c9cbec5f…dcca30c`，
SRC_SHA256 `7bd0632f…f05f5636`，源码包 7 397 989 字节。

# GitLite v1.2.93（设置里那 8 个输入框也进框架了，顺手收了 5 类界面件）

> 上一轮的判据是「是不是设置相关」，于是 8 个设置输入框留在框架外。这一轮判据换成
> **占位尺寸**：占满一行的（URL / Key / 令牌）走同一个，74px 右对齐的数字框走同一个。
> 同一套判据顺手推行到弹层底栏、空态、设置行、表单格。版本号 1.2.93 / versionCode 1002093。

## 1. 输入框：全应用 0 处手写

| 原状 | 现在 |
| --- | --- |
| `ds-slow` / `ds-keep`（数字）、`ds-sample`（URL）、`ce-prefix` / `ce-label`（通道）、`tk`（令牌）、`cid`、`exp-days`（天数）8 处手写 | 全走 `UI.input`，宽度只有两档：默认占满、`size:'num'`（74px 右对齐） |
| 数字框宽度写在 `.ds-num .input` 里 —— 谁套了这层壳谁才窄 | 宽度归输入框自己（`.input.num`） |

「填 DeepL Key / 百度 APP ID / 百度密钥」本来就走 `UI.prompt`（内部 `UI.input`），
所以现在它和「测速样本地址」确实共用一个框架。

## 2. 另外收掉的四类

| 件 | 原来重复几处 | 现在 |
| --- | --- | --- |
| `UI.numBox` | 3（慢阈值 / 进度保护比例 / 活动天数） | 一个调用，`unit` 一起给 |
| `UI.settingRow` | 3（同上的「左标题 + 说明 + 右控件」行） | 一个调用 |
| `UI.sheetFoot` | 34 处弹层底栏手写按钮组 | `{ ok, cancel, danger, okDisabled, extra }` |
| `UI.empty` | 4 处手写空态（日志、动态、`errorBox`、我的仓库空），图标 32/36/40 三个尺寸 | 统一，支持 `raw` 与 `actions`，尺寸一档 |
| `UI.field` | 82 处表单壳 | 新增共用件，本轮迁 10 处纯「标签 + 一个输入框」；余 72 处是 textarea / select / 多控件，不强转 |

## 3. 顺带修的中英混排

底栏按钮、设置行、表单标签大量直接写中文（`'<button …>取消</button>'`），英文界面下就半边英文半边中文。
新增 `U.i18nText()`：查得到词条换语言，带标签或查不到原样返回；三个共用件内部都过一遍，补 11 条词条
（创建议题 / 前往仓库 / 加入评审 / 应用 / 开始构建 / 提交评审 / 提交评论 / 留在首页 / 确认删除 / 确认合并 / 转移）。

**验证**（无头 Chromium + 桩接口）：`UI.sheetFoot` 单按钮 / 危险+禁用 / 带取消 三种输出正确；
`UI.confirm` 仍 `data-no`/`data-yes` 且点确定 resolve(true)；登录页令牌框 `class=input type=password`、眼睛按钮仍在；
下载设置 2 行 + 2 个 `.input.num`；活动筛选时间范围行 `Time range` + `cursor:default` + `input num`；
英文界面底栏不再出现中文。包内前端 32 文件 0 问题，词条 1455 条零死键。

包信息：`com.githublite.app` 1.2.93 / 1002093，APK 1 222 917 字节，SHA-256 `5dbab6c8…9fc884e2`，
SRC_SHA256 `c43f93e5…66c2e15d`，源码包 7 396 645 字节。

# GitLite v1.2.92（搜索框和输入框只有一套实现）

> 全应用原来有 5 处手写搜索框、一份面板内建搜索框、约 55 处手写的单行 `<input>`，
> 每处各写一遍属性、转义、清除按钮和事件接线，改一处样式要动十几处。现在收成
> `UI.input` / `UI.searchBox` / `UI.onSearch` 三个共用件。版本号 1.2.92 / versionCode 1002092。

## 1. 三个共用件

| 件 | 职责 |
| --- | --- |
| `UI.input(o)` | 单行输入框唯一出口；`value`/`placeholder` 内部统一转义（调用方不再 esc，避免双重转义），未传 `autocomplete` 就不输出该属性，生僻属性走 `attrs` |
| `UI.searchBox(o)` | 「放大镜 + input + 清除按钮」整块 markup，`id` 默认 `q`、清除按钮默认 `<id>c`，`clear:false` 不渲染清除按钮 |
| `UI.onSearch(scope,id,cfg)` | 统一接线 `input` / `enter` / `clear`，并负责清除按钮显隐；返回 `{el, value(), sync()}` |

## 2. 迁移面

| 位置 | 原状 | 现在 |
| --- | --- | --- |
| 搜索页、我的仓库、我的 Star、分支选择 | 各自手写搜索框 markup + 手挂 `oninput/onclick` | `UI.searchBox` + `UI.onSearch` |
| 分支选择 | 只有放大镜，**没有清除按钮** | 补齐清除按钮 |
| 收藏夹命名框 | 手写带铅笔图标的输入行 | `UI.searchBox({icon:'pencil', clear:false})` |
| 我的仓库 / 我的 Star / 粉丝 / 关注 / 组织 / 动态 / Gist 面板 | `UI.listPanel` 内部手写搜索框 | 改用同一套，`filter()` 末尾统一 `sync()` |
| 其余约 55 处单行输入框（仓库页 38 处、我的页、详情页、议题扩展、仓库扩展、`UI.prompt`） | 手写 `<input class="input" …>` + 各处 `U.esc` | `UI.input({...})` |
| 下载设置、缓存编辑、令牌 / Client ID / 活动窗口天数 | 手写 | **保留**（设置类，按需求不纳入） |

## 3. 顺手修的两处

- 搜索页占位文案原为硬编码中文，英文界面下也是中文 —— 补 `搜索仓库、用户、代码…` 词条并改走 `I18n.t`。
- 分支选择框此前缺清除按钮（其余四处都有），补齐。

**验证**（无头 Chromium + 桩接口）：仓库列表输入即过滤、清除按钮随输入显隐、点清除值清空且列表复原；
搜索页 `#q`/`#clr`/`#go` 显隐联动；Gist 新建弹层与新建仓库弹层输入框属性正确（`mono`/`spellcheck`/`autocomplete`）、
`div` 标签平衡 13/13 与 40/40；粉丝面板搜索框关闭后行数复原；`我的 Gist` 面板搜索提示 `No gist matches`。
包内前端 32 文件 0 问题，词条表零死键。

包信息：`com.githublite.app` 1.2.92 / 1002092，APK 1 220 557 字节，SHA-256 `4f12c10d…a244b519`，
SRC_SHA256 `47d80de1…7a148204a`，源码包 7 393 017 字节。

# GitLite v1.2.91（我的几份列表去掉重复 tab 条、入口统一叫「我的 X」）

> 「我的仓库 / 我的 Star / 我的组织 / 我的粉丝 / 我的关注」点进去，头上还顶着一排八个 tab，
> 等于两层入口叠着；「我的」页和首页上又有几个按钮叫「组织」「议题」「通知」，看名字不知道
> 是谁的。版本号 1.2.91 / versionCode 1002091。

## 1. 这五份列表不再顶 tab 条

| 位置 | 原行为 | 现在 |
| --- | --- | --- |
| 我的仓库 / 我的 Star / 我的组织 / 我的粉丝 / 我的关注（看自己） | 资料卡下方仍画一排八个 tab | 不画 tab 条，标题直接是档名 |
| 概览 / Gist / 动态（看自己） | 同样有 tab 条 | 保持不变（这几档要靠 tab 互相切） |
| 别人的主页 | 资料卡 + tab 条 | 完全不变 |

标题取值：我的仓库 / 我的 Star / 我的组织 / 我的粉丝 / 我的关注；英文对应
`My repositories` / `My stars` / `My Organizations` / `Followers` / `Following`。

## 2. 入口名字统一带「我的」

| 位置 | 原名 | 现在 |
| --- | --- | --- |
| 首页九宫格 | 组织 | 我的组织 |
| 我的页 | 议题 | 我的议题 |
| 我的页 | 拉取请求 | 我的拉取请求 |
| 我的页 | 组织 | 我的组织 |
| 我的页 | 通知 | 我的通知 |
| 我的页 | Starred（英文） | My Stars |

## 3. 返回层级重新对齐

| 问题 | 修法 |
| --- | --- |
| 「我的」页统计行那四个数字是裸 `<a href="#/…">`，浏览器自己写一条 hash 历史，`routeDepth` 不涨 —— 进列表后顶栏不认为「有上一层」 | 改走 `Router.go`，深度照常 +1，返回一步回「我的」 |
| 深度为 0 时（外部链接直达 `/me?tab=orgs`）按返回被兜底甩回首页 | `App.handleBack` 先判「是不是自己名下」：是就回 `/profile` |
| 进这五档后还要靠 tab 条才能换档，历史里攒出多层 | 不再画 tab 条，层级固定为「首页 / 我的 → 这一份列表 → 单条详情」 |

## 验证

| 项 | 结果 |
| --- | --- |
| 包内前端 | 核对 32 个文件，0 个有问题 |
| 无头断言 | 五个档位 `#utabs` 均不存在、标题为档名；`/me?tab=orgs` 直接进入后按返回 → `#/profile`；首页点「我的组织」深度 +1、返回回首页；别人的主页资料卡与 tab 条仍在 |
| 源码包 | 7 390 159 字节 |
| 词条 | 新增 `我的组织`、`我的通知`、`我的粉丝`、`我的关注`；`me.issues/me.prs/me.orgs/me.notifications/me.stars` 中英文同步改名 |

---
# GitLite v1.2.90（个人主页切档不压历史 + 统一列表面板）

> 账号名下的八个 tab 切来切去，按返回键得倒着走一遍才出得来；点进自己的主页还要先看
> 一整块头像/简介/关注按钮。版本号 1.2.90 / versionCode 1002090。

## 1. 切档不再写进历史

| 位置 | 原行为 | 现在 |
| --- | --- | --- |
| 个人主页 概览 / 仓库 / Star / Gist / 动态 / 粉丝 / 关注 / 组织 | `Router.go('/login?tab=…')`，每切一次压一条 | `Router.replace`，只换当前这条 |
| 我的 Gist「我的 / 已 Star」 | `Router.go('/gists?type=…')` | `Router.replace` |

返回键因此直接回上级（首页 / 搜索），从详情页回来仍回到这一页——带着最后选的那一档。
判定路径上 `#/issues/mine?state=` 这类不在 `TAB_ROOTS` / `tabSubKey` 里的 tab 页，
`pushRoute` 本来就算「深度 +1」，只能靠 replace 解决。

## 2. 看自己不再铺资料卡

`P.user` 拆成「资料卡 + tab 条」两段：`isMe` 时只拼 tab 条 + 内容区。

| 保留（自己名下） | 收起（看别人才出） |
| --- | --- |
| tab 条、这一档的列表 / 概览 | 头像、昵称、`@login`、数字 ID、简介、公司 / 地点 / 邮箱 / 站点、加入时间 |
| 右上角菜单（含「编辑资料（网页端）」） | 粉丝 / 关注 / Star / Gist 计数行、关注按钮 |

资料卡里的「编辑资料」按钮随之删掉（自己名下资料卡不渲染，那个分支点了也没人看见），
入口移到右上角菜单第一项。

## 3. 一个列表面板，三处共用

`ui.js` 新增三个共用件，替掉三套各写各的实现：

| 新增 | 作用 |
| --- | --- |
| `UI.listPanel(host, cfg)` | 分段 + 搜索框（带清除）+ 列表容器 + 骨架，可挂 `onSeg`、`filter()` |
| `UI.listState(box)` | 四种状态：`loading` / `empty` / `error` / `list`（含 `bindRepoCards`） |
| `UI.filterRows(box, kw, tip)` | 按行筛：优先 `data-q`，没有就退回 `textContent`；零命中在末尾补一句提示 |

改造后的消费者：

- 「我的议题 / 我的 PR」：删掉自己的搜索框、`data` 累加 + 整段重画那套筛法，改走面板
- 「我的 Gist」：删掉手写的 `applyFilter`、`#gq` / `#gqc`、`.gq-empty`，改走面板
- 「粉丝 / 关注 / 组织 / 组织成员 / 动态 / Gist」六个渲染器：骨架、空态、错误统一走
  `UI.listState`，画完调 `panel.filter()`，并各自接受可选 `panel` 参数（看别人主页时传空，
  行为不变）
- 自己名下的 概览 / Gist / 动态 / 粉丝 / 关注 / 组织 各档多一个「筛选列表」框；
  仓库与 Star 两档自带排序 + 服务端筛选，不再叠第二个搜索框

## 验证

| 项 | 结果 |
| --- | --- |
| 包内前端 | 核对 32 个文件，0 个有问题 |
| 词条表 | 新增 `筛选列表`、`编辑资料（网页端）`，删死键 `换个关键词：标题、仓库名或 #编号` |
| 源码包 | 7 388 328 字节 |
| 无头断言 | 自己主页无 `.profile-head`、8 个 tab；连切 4 档 `history.length` 增量 0；粉丝页筛 `fan1` 剩 1 行、`zzz` 出提示且 0 行；我的 Gist 切档增量 0 且 hash 变 `type=starred`；我的议题切档增量 0、筛 `alpha` 剩 1 行；看别人主页资料卡仍在 |

---
# GitLite v1.2.89（修复提交更改失效）

> 在文件页改完内容点「提交更改」，按钮点下去毫无反应：不转圈、不弹提示、也不发请求。
> 版本号 1.2.89 / versionCode 1002089。

## 1. 根因

提交前要把正文编码成 Base64（`contents` 接口要求 `content` 是 base64），编码函数 `b64()`
原先写在「一键打包 APK」向导那块代码里（向导拼工作流正文也用它）。v1.2.86 整块删掉向导时
它被一起带走了 —— 新建文件、就地编辑、整屏编辑三处调用全指向一个不存在的函数。
异常发生在 `onclick` 同步调用的一瞬间，`UI.loading()` 还没开，所以既没转圈也没 toast。

## 2. 改法

| 点 | 说明 |
| --- | --- |
| 实现 | `TextEncoder` 取 UTF-8 字节 → 逐字节 `String.fromCharCode` → `btoa` |
| 为什么不能直接 `btoa(str)` | 只认 Latin-1，一个中文或 emoji 就抛 `InvalidCharacterError` |
| 老 WebView 兜底 | 无 `TextEncoder` 时用 `unescape(encodeURIComponent(s))` |

顺带全文件扫了一遍「调用了但没定义」的函数，只剩 `b64` 一个漏网的，别处没有连带。

## 3. 验证

无头 Chromium + 桩 `contents`：进 `#/o/r/blob/a.txt?ref=main` → 双击代码行就地编辑 →
改成含中文的内容 → 点「提交更改」：`PUT /repos/o/r/contents/a.txt` 发出 1 次，
`message=Update a.txt`、`branch=main`、`sha=abc123`，`content` 解回来与输入完全一致。

包信息：1.2.89 / 1002089，APK 1 216 305 字节，SHA-256 `df3ac654…1172479c`。

# GitLite v1.2.88（议题列表切档不再压历史）

> 「我的议题」页的待处理 / 已完成 / 全部是同一页的筛选档，不是往里走一层。
> 以前每切一次就压一条历史 —— 切三次再按返回得把三档倒着走一遍才出得来。
> 版本号 1.2.88 / versionCode 1002088。

## 1. 改法

| 位置 | 改前 | 改后 |
| --- | --- | --- |
| `page-home.js` 的 `#mseg` 点击 | `Router.go('/issues/mine?state=…')` | `Router.replace(…)`：换掉当前这条历史，深度不变 |
| 连切后按返回 | 退回上一档 | 直接退出这一页 |
| 进议题详情再返回 | 回到当时那一档 | 不变：详情那次是真 push，返回到的正是被替换过的那条（带着最后选的档） |

`/pulls/mine` 走同一个处理器，一并生效。

## 2. 验证

无头 Chromium + 桩接口：进页面 `history.length` 3，切「全部」「已完成」后仍为 3（`delta=0`），
hash 为 `#/issues/mine?state=closed`，列表 2 行；`history.back()` 一次即离开到上一页。
`verify-apk-web.py` 核对 32 个文件 0 个有问题。
包信息：1.2.88 / 1002088，APK 1 215 741 字节，SHA-256 `8f1e530c…1166a102`。

# GitLite v1.2.87（名称对齐 / 活动窗口可调 / 首页减负 / 议题可筛）

> 四件小事，都是「页面自己讲不清」的地方：按钮叫错了名字、活动流的时间口径写死在代码里、
> 首页挂着一节半成品议题、议题列表上百条却没法找一条。
> 版本号 1.2.87 / versionCode 1002087。

## 1. 「手动触发构建」→「手动触发工作流」

触发的是工作流（`workflow_dispatch`），同一个工作流可能跑测试、跑发布、跑 lint，
叫「构建」只覆盖了其中一种。按钮文案与代码注释一起改。

## 2. 探索页活动：默认最近 15 天，可在筛选面板里调

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 默认窗口 | 30 天（`OWN_WINDOW` 常量） | 15 天 |
| 能不能调 | 不能，写死在代码里 | 「活动筛选」面板顶部「时间范围」数字框，1～90 天，失焦/回车即生效 |
| 存在哪 | — | `explore_days`（`Store.setJSON`） |
| 清缓存 | — | 进 `App.KEEP_KEYS`，任何清法都不动；不在 `SETTING_KEYS` 里，连「勾选类设置」也清不到 |
| 改完怎么生效 | — | `applyDays()` 作废池子 / 去重表 / 各源「已取过」标记 + 丢掉按旧窗口筛完的公告缓存，再重取；在飞请求不打断，渲染前 `visibleItems()` 按新窗口再筛一刀 |

全部分类（动态、发布、Star、我的仓库、建议、公告）共用一个窗口；「建议」没有时间戳，
它的搜索条件也换成同一窗口（`pushed:>=` 当天日期现算）。

## 3. 首页移除「待处理议题」

连同 `homeIssues()` / `issueRow()` 和那段分段加载的说明一起删。首页现在只发一个 `/user`，
一回来整页铺出来；议题去「我的议题」看（同一份查询、能切状态、还能筛）。

## 4. 我的议题：顶部加筛选框

| 项 | 说明 |
| --- | --- |
| 位置 | 分段控件下方、列表上方 |
| 命中 | 标题 / `owner/repo` / `#编号` 任一包含，不区分大小写 |
| 实现 | 纯本地筛 —— `data` 存已取条目，`paint()` 整段重画；分页照旧，筛选不缩窄请求 |
| 空态 | 有数据零命中 → 「没有匹配的条目」；一条都没到 → 留骨架屏，不先摆「没有相关内容」 |

## 5. 验证

| 检查 | 结果 |
| --- | --- |
| 词条 | 1438 条，死键 0，重复 0（新增 9、删 2） |
| 语法 | 全部 JS 过 `node --check` |
| 构建 | `:app:assembleRelease` 通过；`verify-apk-web.py` 核对 32 个文件 0 个有问题 |
| 包信息 | 1.2.87 / 1002087，APK 1 215 517 字节，SHA-256 `f8ddae9d…4b951e97` |

# GitLite v1.2.86（删掉「一键打包 APK」向导）

> 上一轮只讲原理，这一轮按结论动手：这条向导要替用户往仓库里写 `.github/workflows/build-apk.yml`
> 并立刻 dispatch，质量全押在三段字符串拼出来的 YAML 上，边角上都是坑。
> 整条拆掉，只保留真正在做事的：产物下载、手动触发构建、运行详情。
> 版本号 1.2.86 / versionCode 1002086。

## 1. 为什么删

| 向导里的实现 | 后果 |
| --- | --- |
| `find . -name build.gradle` 后 `sed` 改版本号 | 连 library 模块、示例工程一起改，`versionName` 在 library 里本就无效 |
| `find . -name "*.apk" \| head -1` 改名 | 多 ABI / 多 module 只改一个，其余静默不动 |
| ZIP 模板 | 产出 `app.zip`，压根不产 APK，入口却叫「打包 APK」 |
| 口令派生 keystore（`SHA1PRNG(sha256(seed))`） | 6 位字母数字即可穷举出同一把签名密钥，安全性名不副实 |
| `detectProject` 只看默认分支根目录 | KMP / `app/` 子模块工程误判成 Android，构建必然失败 |

## 2. 页面

| 位置 | 改前 | 改后 |
| --- | --- | --- |
| Actions 标签顶部 | 「一键打包 APK」（主按钮）+「手动触发构建」 | 只留「手动触发构建」 |
| 无工作流时点手动触发 | 自动跳进打包向导 | toast：这个仓库还没有可手动触发的工作流，需先在 `.github/workflows` 里添加配置 |

## 3. 一并删掉的代码

| 位置 | 内容 |
| --- | --- |
| `page-repo.js` | 整块约 690 行：`WF_TEMPLATES`（android / flutter / zip）、`yamlHead`、`onBlock`、`artifactName`、`versionStep`、`renameStep`、`signStep`、`yq`、`SIGN_SECRETS`、`detectProject`、`buildApkWizard`、`pickBuildTemplate`、`writeWorkflowAndRun` |
| `JsBridge.java` | `makeKeystore()` |
| `KeyTool.java` | 整文件删除（口令派生密钥对 + 自签证书 + PKCS12 打包，只服务上面那个方法） |
| `api.js` | `Native.makeKeystore()`、`Native._ks()`、`_ksCbs` |
| `app.css` | `.list-row.sel`、`.wf-preview*`、`.field > label.sub`、`.input.bad / .textarea.bad`、`.err-hint`、`#wf-code` |
| `i18n-strings.js` | 50 条失效词条，另补 1 条新的英文对照（无工作流时的提示），现 1431 条零死键零重复 |

保留：`b64()`（改文件 / 议题 / wiki 都在用）、构建产物列表与「下载 ZIP / 解压并安装」、运行详情、
日志、重跑、取消、工作流筛选。

## 4. 验证

| 检查 | 结果 |
| --- | --- |
| 残留引用 | `addwf` / `buildApkWizard` / `WF_TEMPLATES` / `makeKeystore` / `KeyTool` / `_ksCbs` 全 0 命中 |
| 语法 | `node --check` 三个改动文件全通过 |
| 词条 | 1431 条，死键 0，重复 0 |
| 构建 | `:app:assembleRelease` 通过；`verify-apk-web.py` 核对 32 个文件 0 个有问题 |
| 包信息 | 1.2.86 / 1002086，APK 1 214 401 字节（比上版少 13 712 字节），SHA-256 `cdb3a517…7a49e854` |

# GitLite v1.2.85（清缓存说清账 / 代码视图三处硬伤 / 死代码清扫）

> 三件事一起做：清除缓存改成「可清理多少、保留多少、清完还剩多少」；
> 代码视图修掉 tab 缩进、行号裁位、末尾空行与大文件卡死；
> 全仓扫一遍历史残留，删掉 4 个死桥方法、1 个死类、6 条死样式、5 条死词条。
> 版本号 1.2.85 / versionCode 1002085。

## 1. 清除缓存：账目拆成两半，清完不关面板

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 顶部口径 | 一个「当前占用」合计，里面含永远清不掉的「设置与记录」 | 拆成「可清理 X / 保留 Y」，保留项单独一行灰字 |
| 清理过程 | 点「清除」→ 立刻关面板 → 900ms 后弹一句「已清除 X」 | 按钮变「清理中…」并禁用；面板留着；0.4s 后原地刷新账目 |
| 结果 | 只报清了多少，看不到还剩多少 | 每行数字刷新为清零后的值，再报「已清除 X」，底部换成「关闭 / 完成」 |
| WebView 释放 | 掐 900ms 猜一次 | 0.4s / 1.2s / 2.4s 补读，只在**确实变小**时改写数字 |
| 通道测速缓存 | 单独一个「清」按钮 | 并入主清单（清缓存本来就会连带清它，多一枚按钮是多余入口） |

原生侧顺手修了一个真问题：`clearCacheDeep()` 原来连 `cacheDir` **根目录**一起删，
而 WebView / 图片代理随时往这个目录里写，清完那一瞬的写入会拿到 NoSuchFileException
（表现为清完有几张图忽然不显示）。现在只清内容、保留根目录。

## 2. 代码视图：四处渲染修正

| 问题 | 现象 | 改法 |
| --- | --- | --- |
| tab 宽度 | 用 tab 缩进的文件（YAML / Python / Makefile）缩进看着深一倍 | `.code-lines` / Markdown 代码块 / 编辑器统一 `tab-size: 4` |
| 行号裁位 | 一万行以上的文件行号是 5 位，4em 的框把最后一位裁掉 | 行号栏宽按总行数位数算，写进 `--ln-w`（5 位 → 5.10em） |
| 末尾空行 | 文件以 `\n` 结尾时凭空多一行，行号虚高 1 | 分割后丢掉尾部那一个空行（GitHub 的行数就是换行符个数） |
| 超大文件卡死 | 几万行的 min.js 逐行建 div，首屏白屏数秒 | 只读预览最多画 4000 行，末尾一行「仅显示前 4000 / 4500 行」（编辑器不截断，否则光标错位） |
| 不换行横向滚动 | 长行靠溢出滚动，手指拖动常常只带动一点 | 非换行模式下 `.crow` 撑到 `max-content`，行号仍粘左 |

## 3. 历史残留清扫

| 位置 | 删掉的东西 |
| --- | --- |
| `JsBridge` | `certSha256()`（唯一调用方 `certSha()` 已死）、`clearProbeCache()`（按钮已删，`clearCacheDeep` 本就顺带清） |
| `MainActivity` | 整条签名拦截链：`guardPassed()`、`showUnofficialBuild()`、`onResume` 二次校验 —— `SignCheck.isOfficial()` 早已恒真，这条链一行都走不到 |
| `SignCheck.java` | 整个文件删除（唯一的调用方就是上面那条死链） |
| `app.css` | 6 条没人用的规则（`.ch-open` / `.code-block` / `.fp-card` / `.fp-item` / `.loadmore` / `.notif-hint` / `.btn-group` / `mb8` / `mt16` / `.task-list-item` / `.btn .ellip`）＋ 27 条 `data-device="tablet"` 平板规则（形态只有 phone / split 两种，那档已废除） |
| `i18n-strings.js` | 5 条旧清缓存文案 + 本次改写后失效的 5 条，现 1480 条零死键、零重复 |
| `tools/` | `_probe_yunx_tmp.py`（一次性验证云速通道的临时脚本，功能早删了） |
| `page-user.js` | 死函数 `certSha()` 与它的悬空注释 |

## 4. 验证

| 检查 | 结果 |
| --- | --- |
| 无头 Chromium · 清除缓存面板 | 打开即列出 5 行占用 + 「可清理 / 保留」；点「清除」→ 各行归 0、勾选行消失、脚注变「关闭 / 完成」、Toast「已清除 13 KB」 |
| 同上 · 白名单 | `gh_tr_baidu_key` 清完仍在；`search_hist_v1` 被清；`prunePrefs` 收到的白名单含该键 |
| 无头 Chromium · 代码视图 | 4500 行文件渲染 4000 行 + 提示行「仅显示前 4000 / 4500 行」；`a\nb\nc\n` 渲染 3 行；`tab-size: 4`；行号栏 5.10em |
| 单测 | `run-slow-sim.sh` 15/15、`run-name-sim.sh` 5/5 |
| 死码复扫 | 未引用函数 0（IIFE 名不计）、死词条 0、未引用 CSS 类 0（`av-*` / `w*` 为动态拼接） |
| 包内前端 / 语法 | `verify-apk-web.py` 32 文件 0 问题；全量 `node --check` 通过；`:app:compileReleaseJavaWithJavac` 通过 |

---
# GitLite v1.2.84（文件页路径逐段可点，长路径不再截掉文件名）

> 文件详情页顶上那条路径原来是一整块灰色死文字：想回上一层只能按返回键，
> 而它又是 nowrap + 尾部省略，长路径最先被砍掉的正好是文件名。
> 版本号 1.2.84 / versionCode 1002084。

## 1. 目录段变成链接，文件名是当前位置

| 段 | 改前 | 改后 |
| --- | --- | --- |
| 目录（`a/b/c` 这些） | 灰字，点不动 | 强调色按钮，点了直接跳到那一层（与目录页面包屑同一个路由） |
| `/` 分隔符 | 无（就是字符串里的一撇） | 独立的淡色分隔符，语义清楚 |
| 文件名 | 灰字，且常被省略号吃掉 | 正文色加粗，完整显示 |

复用了目录页面包屑的配色（`--accent`），但不复用它的结构调整：文件页这行右边
还有「分支 + ⋯」两枚按钮，路径必须是可收缩的一栏，所以 `.fbread` 单独一套样式
（`flex: 1 1 auto; min-width: 0; overflow-x: auto`）。

## 2. 长路径：横向可拖，默认先亮出文件名

| 行为 | 说明 |
| --- | --- |
| 默认位置 | 溢出时先滚到最右 —— 文件名比路径开头有用 |
| 拖拽 | 单行横向滚动，不换行、不把页面撑高 |
| 两端渐隐 | 左/右还有内容时各自 14px 渐隐（`fade-l` / `fade-r`），不留「这看着就是全路径」的误判 |
| 不再截断 | 目录段和文件名都取消 `max-width` + `ellipsis`：那等于把超长名字从尾部砍掉，正是这一版要修的老毛病 |

## 3. 验证

| 检查 | 结果 |
| --- | --- |
| 无头 Chromium（桩接口）· 短路径 `#/o/r/blob/.github/workflows/only-to-git.yml` | 两段目录 `color: rgb(0,122,255)`、`cursor: pointer`；文件名正文色；无溢出、无渐隐类 |
| 同上 · 点第一段 | hash 变 `#/o/r/tree/.github?ref=master` |
| 无头 Chromium · 深路径（4 段目录 + 32 字符文件名，430px 宽） | `scrollWidth 876 > 430`，初始 `scrollLeft === max`（文件名完整可见，`scrollWidth === clientWidth`）；类名 `fbread mono fade-l`；拖回 0 后变 `fade-r` |
| 包内前端 / 语法 | `verify-apk-web.py` 32 文件 0 问题；`node --check` 通过 |

---
# GitLite v1.2.83（上传文件夹 404：/git/blobs 被写死成 PUT）

> 「上传文件夹」的每个文件都报 `上传 X 失败：Not Found`，单个文件上传却正常。
> 根因是原生那条流式上传桥把 HTTP 方法写死成 PUT，而给文件夹上传建 blob
> 走的 `/git/blobs` 只认 POST —— GitHub 把 `PUT /repos/o/r/git/blobs`
> 当成不存在的路由，回 404 且 message 恰好是「Not Found」。
> 版本号 1.2.83 / versionCode 1002083。

## 1. 根因：两条上传路共用一个方法，方法却不一样

| 用途 | 端点 | 该用 |
| --- | --- | --- |
| 单文件 / 直接传文件到某个路径 | Contents API `/repos/o/r/contents/{path}` | **PUT** |
| 上传文件夹（先给每个文件建 blob） | Git Data `/repos/o/r/git/blobs` | **POST** |

`JsBridge.uploadMultipartB64(...)` 原来硬编码 `Http.requestMultipart("PUT", …)`，
注释还写着「Contents API 只认 PUT」。于是文件夹上传的第一个请求就打空：
GitHub 对 `PUT .../git/blobs` 返回 `404 {"message":"Not Found"}`，
被 `postBlobRetry` 原样当成错误原因，汇总成
「2 个文件上传失败：上传 Lark/GitLite-1.2.80-arm64-v8a.apk 失败：Not Found」。

实测（同一份 body，同一条 PAT）：

```text
PUT  /repos/lhj3432/Gitlite/git/blobs  → 404 {"message":"Not Found"}
POST /repos/lhj3432/Gitlite/git/blobs  → 201 {"sha":"48cef531…"}
```

## 2. 改法：方法交给调用方，默认仍是 PUT

| 层 | 改动 |
| --- | --- |
| `JsBridge` | 新增 `uploadMultipartB64Method(id, url, method, uri, headers, head, tail)`，方法只放行 POST/PUT/PATCH，其它回落 PUT；原 `uploadMultipartB64(...)` 变成它的 `PUT` 委托，老调用方零改动 |
| `Http` | 不动（`requestMultipart(method, …)` 本来就支持指定方法，默认重载的 POST 没人用了） |
| `api.js` | `uploadMultipartB64(url, uri, headers, head, tail, method)` 增加可选第 6 参，默认 `'PUT'`；桥里没有新方法而调用方要 POST 时直接报「当前版本不支持这种方式上传」而不是发出去挨 404 |
| `page-repo.js` | `postBlobRetry` 传 `'POST'`；单文件上传那处不传，仍是 PUT |

## 3. 验证

- `:app:compileReleaseJavaWithJavac` 通过；`tools/verify-apk-web.py` 核对 32 个文件 0 问题。
- 无头 Chromium + 桩桥：带 `'POST'` → `uploadMultipartB64Method` 收到 `POST`；
  不带参 → 收到 `PUT`（走同一条新桥）；小写 `'post'` 归一成 `POST`。
- 真实 API 对照见上（404 → 201）。

---
# GitLite v1.2.82（发布详情页顶栏只留一枚下载图标 + 文件夹菜单去掉下载项）

> 两处「两个入口都叫下载」的收口：发布详情页右上角那枚「下载源码包」删掉，
> 常驻的「下载管理」换成 download 图标；仓库文件夹的长按菜单里
> 「下载（暂不支持整个目录）」那个点不动的灰条目整条删除。
> 版本号 1.2.82 / versionCode 1002082。

## 1. 发布详情页：顶栏一个图标，源码包挪进正文

| 位置 | 改动 |
| --- | --- |
| 右上角「下载源码包」按钮 | 删除（它和「下载管理」并排，两个都叫下载，容易点错） |
| 右上角「下载管理」图标 | `archive` → `download`（撞车没了，不必再绕） |
| 发布正文 | 新增「源码」一节，一行 `vX.tar.gz`，走同一个 `data-dl` 事件委托 |

源码包不能凭空消失：GitHub Release 的 tarball 本来就不在 assets 列表里，
删掉按钮就没入口了，所以挪成正文里的一行 —— 位置更靠近它说明的版本。

## 2. 文件夹长按菜单：去掉点不动的「下载」

`fileOpsMenu` 里文件夹那条 `{label:'下载（暂不支持整个目录）', disabled:true}` 整条删除。
一个灰着的按钮摆在菜单里只会让人以为坏了；「整个目录打包下载」git 本身也没有
（要把整棵子树的 blob 全拉下来再压，代价和失败面都大）。要下目录里的东西，
点进去逐个下，或者在发布页下源码包更实在。

文件那几条（复制内容 / Raw 链接 / 下载文件 / 分享）不变，顺带删掉
「下载（暂不支持整个目录）」与两条历史死词条。

## 3. 验证

- 无头 Chromium（桩接口）：发布详情页 `#appbar-actions .icon-btn` 从 3 枚变 2 枚
  （Downloads + 翻译），第一枚 `innerHTML` 等于 `window.icon('download',22)`、
  不等于 archive；正文存在 `data-dl="…/tarball/v1.2.82"` 的源码包行。
- 仓库页 `/o/r`：长按文件夹 → 菜单 `Open | 需要写权限才能删除`，无下载项；
  长按文件 → `Open | 复制内容 | 复制 Raw 链接 | 下载文件 | 分享 | …`，下载仍在。
- 全量 `node --check` 通过；词条 1478 条、零重复；`verify-apk-web.py` 32 文件 0 问题。


---

# GitLite v1.2.81（修「不可用」红色被别的通道带跑 + 测速轮次隔离）

> 上一版的红色是**整屏聚合**判的：只要任意一条通道读出过字节，其余所有
> 「不可用」都转灰。于是 A 通道红了、B 通道随后测出速度，A 的红当场消失。
> 这一版把判定改成逐行，并给每轮测速发了号，旧轮次的结果一律作废。
> 版本号 1.2.81 / versionCode 1002081。

## 1. 红/灰改成逐行判定

| 这一条通道自己 | 显示 |
| --- | --- |
| 这一轮一个字节都没读到（state=fail） | **红**「不可用」 |
| 读到了数据 | 速度（ok 色），本来就不会红 |
| 样本本身取不到（整轮零数据） | 「无法测速」灰 + 面板顶部提示条 |

别人的通道通不通，不再影响这一行的颜色。测速跑完颜色也不自己变；
点「重新测速」就是新一轮判定。

## 2. 每轮测速发号，旧轮次结果全丢

一轮里每条通道各跑一个线程，收尾时把 `probing` 置回 false。用户在轮次没跑完时
再点一次「重新测速」（或关面板又立刻打开），就会两轮同时跑，于是：

| 症状 | 原因 |
| --- | --- |
| 刚测出速度的通道又变红 | 旧轮次的线程写进来的 -1 盖掉了新成绩 |
| 剩下几条永远「测量中…」 | 旧轮次先收尾，把 `probing` 置 false，前端当场停掉轮询 |

修法：`probeRound` 计数器，`startChannelProbe()` 领号；派活前、写结果前、
判「样本取不到」前、收尾前都先对号，不是当前轮次的动作直接丢。

## 3. 「样本取不到」不再跨轮沿用

`probeTargetOk` 只在整轮跑完时重算，开测时本来不重置。上一轮全灭的话，
新一轮开头几秒里每条失败的通道都会被旧结论判成「无法测速」（灰）而不是
「不可用」（红）—— 这也是一种「红色被别的状态干扰」。现在开测即把
`probeTargetOk` 置 true、`probeAsset` 清空，结论只在新一轮跑完时落定。

## 4. 验证

- 无头 Chromium（桩接口）：全失败 → 3 行红、取色 `rgb(255,59,48)`；
  云析通道 + 直连出数、加速4 失败 → **红只有 1 行，且就是加速4**
  （上一版这里会全灰）；只有直连通 → 两条镜像各红一行；
  `targetOk=false` → 三行都是「无法测速」灰、红为 0、顶部提示条可见；
  `probing=false` 后 `channelProbe()` 不再被调用。
- `tools/run-slow-sim.sh` 15/15、`tools/run-name-sim.sh` 5/5、全量 `node --check`、
  `tools/verify-apk-web.py` 32 文件 0 问题。


---

# GitLite v1.2.80（测速只跑一轮 + 「不可用」默认红 + 下载列表显示通道名）

> 四条：① 老存档里的手动锁通道键（`ch_pref`）确认已在启动时清掉；
> ② 测速面板「开着就一直测」改成**开一轮、量完停**；
> ③ 「不可用」在一条都没读出数据时是红色，出过数据后转回原来的灰，
>    这一轮跑完不重置；④ 下载列表那行显示通道**名字**（以前可能是域名）。
> 版本号 1.2.80 / versionCode 1002080。

## 1. 旧存档：`ch_pref` / `dl_policy` 启动即删

选择通道、通道策略这两套机制已经删了，存档不能留着 —— 留着就是「谁也读不到、
谁也改不了」的死数据，反过来还会误导后来维护的人。`pruneLegacyDlPrefs()` 在
`JsBridge` 构造时跑一次（幂等），把 `GitLite_dl` 里的 `ch_pref`、`dl_policy` 两个键去掉。

## 2. 测速只跑一轮

原生 `startChannelProbe()` 本来就只派一轮（跑完把 `probing` 放回 false），但前端
还在每 500ms 重画同一份结果，文案也还写着「面板开着就一直在测」。现在：

- 文案改成「点开就量一轮，量完就停。下面的速度是这一轮的实测值，」；
- 「重新测速」的副标题改成「再量一轮，量完就停」；
- 轮询只在这一轮还在跑时进行：`probeState.probing === false` 就 `clearInterval`，
  另加 60 拍（约 30 秒）兜底，原生万一把 `probing` 卡住也不会一直转圈；
- 通道编辑（新增/改/删）成功后不再在后台偷偷起一轮测速 —— 测速面板一打开
  本来就会按新清单重跑。

## 3. 「不可用」默认红色，出过数据就转灰

| 时刻 | 颜色 |
| --- | --- |
| 这一轮还一条通道都没读出数据 | **红色**（`--danger`）—— 多半不是某一家的问题，而是整条路（网络 / 样本） |
| 任意一条通道测出过数据 | 原来的弱化灰（`--fg-subtle`，`opacity: .7`）—— 尺子和网络都在，失败只是那一条的事 |
| 这一轮跑完 | **不重置**，保持当时的状态 |
| 点「重新测速」/ 关面板 | 回到初始（先红） |

实现在 `.ch-speed.bad.dead` 这一个类上；`sawBytes` 是面板内的临时状态，不落盘。

## 4. 下载列表显示通道名，不显示地址

`t.ch` 现在保证是名字。修的是根子：`ensureChannelsLoaded()` 里老存档的 `label`
为空（早期版本根本不存名字）或**直接等于域名**（上一版的兜底是 `hostOf(prefix)`）
时，会按来源重算：

- 内置条目 → 一律用出厂清单里的名字（顺带让以后改名也能跟着走）；
- 自建条目 → 空名或名字就是域名时给「自建通道 N」序号名（新增/编辑时同样不再
  用域名兜底），`channelName()` 最后再兜一层「自建通道」，任何情况下都不返回前缀。

顺带把流式下载成功记录里那栏 `channel` 从拼接口子改成名字；下载列表那一行还加了
一道防线：万一拿到的是 `http(s)://` 开头的老值，宁可不显示也不甩一行 URL。

## 5. 验证

- 无头 Chromium（桩接口）：首帧全失败 → 三行 `bad dead`、取色 `rgb(255, 59, 48)`；
  一条出数后 → `dead` 归零、取色 `rgba(60, 60, 67, 0.35)`；`probing=false` 后
  `channelProbe()` 调用次数不再增长（轮询真的停了）；点「重新测速」→ 又回到三行红色，
  `startChannelProbe` 计到 2 次；关面板 `stopChannelProbe` 计到 1 次；
  下载页行尾是 `加速4`，把桩值换成 `https://gh-proxy.at9.net/` 后页面上不出现该地址。
- `tools/run-name-sim.sh`（新增）5/5：内置名、直连、未知前缀、空名、序号名。
- `tools/run-slow-sim.sh` 15/15；全量 `node --check` 通过；词条 1479 条、零重复，
  另清掉 3 条随「测速样本面板」死掉的词条。
- `tools/verify-apk-web.py` 32 个文件 0 问题。


---

# GitLite v1.2.79（测速样本并入下载设置 + 测速只测不选 + 测速入口挪到清单上方）

> 三处「入口和内容不在一个地方」的整理：
> ① 测速样本地址原来单独一个面板，现在就是「下载设置」里的一个输入框，
>    面板本身删掉；
> ② 「选择下载通道」改名「下载通道测速」，选择功能整个移除 —— 只剩量速度；
>    测速面板里的「新增通道」也拿走（它在通道管理里已经有了）；
> ③ 测速入口从「下载设置」挪到「下载通道管理」的通道清单正上方。
> 版本号 1.2.79 / versionCode 1002079。

## 1. 测速样本地址并入「下载设置」

- 原来的「测速样本地址」行与它自己的编辑面板（`openProbeSample`，含恢复默认/保存两个按钮）整块删除。
- 样本地址现在是「下载设置」面板底部的一个 `.field`：标签 + `input.mono` + 提示（留空用内置默认，附默认地址）。
- 输入框失焦/回车即存：`setChannelProbeUrl` 返回 false（不是 http(s)、或有空格）时**退回原值并提示**，不留「框里改了、实际没存」。
- 放整行而不是放行右侧：URL 太长，塞进 74px 的数字框位置会被挤成两行。

## 2. 「选择下载通道」→「下载通道测速」：只测不选

| 项 | 改动 |
| --- | --- |
| 面板标题 | 选择下载通道 → **下载通道测速** |
| 「自动选择」行 | 删除（选通道才有的概念） |
| 通道行点击 | 删除 —— 不再 `setChannel`，行上没有 `data-ch-key`、没有选中态 |
| 「新增通道」行 | 删除（通道管理面板里已有同一入口） |
| 保留 | 重新测速、样本取不到的提示条、每条通道的实时速度 |

随之**整块移除了手动指定通道的机制**（不止界面）：

| 位置 | 删掉 |
| --- | --- |
| `JsBridge` | `KEY_CH_PREF`、`readPreferredChannel()`、`savePreferredChannel()`、`@JavascriptInterface getChannel()` / `setChannel()`、`indexOfKey()` |
| `candidateUrls` | 「用户手动挑过通道就把它顶到最前」的改写与其提示 Toast —— 现在就是 `DownloadChannels.candidates(url, allowMirror)` 的固定顺序 |
| `fireSlowAdvice` | 第三道闸「用户已经手动指定过通道就不提」 |
| `channelRemove` / `channelReset` | 清掉偏好存档的两行 |
| `page-user.js` | 设置页副标题不再读 `getChannel`，改为「直连优先，慢了换道 · 共 N 条」 |

理由：锁一条通道的代价是那条哪天变慢或挂了，用户看到的就是「下载不好使」，而换道机制明明能救。
固定顺序 + 实测换道比「提前猜一条」可靠；留着的偏好存档还会在没有界面能改的情况下把下载永久钉在一条路上。

## 3. 测速入口挪到清单上方

「下载通道管理」面板现在是：提示 → **恢复默认 / 新增通道 / 下载设置** → 分隔 → **下载通道测速**（单行）→ 分隔 → 通道清单。
测速行紧贴清单：读清单和量清单是连着做的两件事。

## 4. 顺手补的三处漏翻

测速面板里「面板开着就一直在测…」「重新测速」「立刻重跑一轮，不等自动轮次」原来是写死的中文，
英文界面下会出现中英混排，这次一并包进 `I18n.t` 并补了词条；同时清掉 8 条随着选择功能一起死掉的词条
（`选择下载通道`、`自动选择` 相关、`此刻最快：`、`自定义地址` 等），词条表 1479 条、零重复。

## 5. 验证

- 无头 Chromium（桩接口）：管理面板三枚按钮文案与顺序、`#ch-speed` 在 `[data-ch-i]` 之前、样本行已不在管理面板；
  测速面板标题为「Test download channels」、无「自动选择」、无「新增通道」、通道行 `onclick` 为空且无 `data-ch-key`、
  速度列正常（512.0 KB/s / Unavailable）；下载设置仅两行数字行 + 样本输入框（`#ds-pick` 已不存在），
  填 `ftp://x` 被拒并回退、填 `https://example.com/s.txt` 落盘且提示「Speed-test sample updated」。
- 尺寸核对：三枚按钮 140～145×33（不换行）、测速行 67px、样本输入框 437×40。
- `tools/run-slow-sim.sh` 15/15 通过；全量 `node --check` 通过；`tools/verify-apk-web.py` 32 个文件 0 问题。

---

# GitLite v1.2.78（通道策略整块移除 + 新增「下载设置」面板）

> 上一版把两个换道刻度塞进了「通道策略」面板，和一套三档排序挤在一起。
> 这版按「一件事一个面板」重排：三档排序整个删掉（它只决定谁排前面，
> 排在后面照样会走到），选通道和两个刻度一起收进新的「下载设置」，
> 入口在通道管理面板的按钮组里，紧挨着「新增通道」。
> 版本号 1.2.78 / versionCode 1002078。

## 1. 通道管理面板：多了一枚「下载设置」

按钮组现在是三枚：**恢复默认 | 新增通道 | 下载设置**。下载设置点开后是新面板，
不再和通道清单混在一起 —— 清单是「有什么」，刻度是「怎么判」，两回事。

面板内容从上到下：

| 行 | 形态 | 说明 |
| --- | --- | --- |
| 选择下载通道 | 可点行（右侧箭头） | 副标题是「此刻走哪条」；点开叠一层选通道面板，回来时副标题就地刷新 |
| 慢阈值 | 文字在左、数字框在右 | 连续 3 秒都低于它就换道 |
| 进度保护速度比例 | 文字在左、数字框在右 | 过半后仍高于「慢阈值 × 此值」就不换道 |

- 默认值与范围（200 KB/s / 32～10240、0.5 / 0.1～1）写在面板顶部一句提示里，
  而不是每个框下面挂两行说明 —— 说明一长，行高被撑到 100px 以上，一屏放不下三行。
- 数字框失焦/回车校验：越界夹回范围并写回框内（填 5 → 32，填 3 → 1），
  不留「框里一个值、实际按另一个跑」。
- 选通道不再「关掉设置再开下一层」：`openChannelPicker(onDone)` 加了关闭回调，
  叠层打开、回来刷新副标题，用户始终在下载设置里。

## 2. 通道策略整块移除

| 位置 | 删掉的东西 |
| --- | --- |
| 前端 `app.js` | `CHANNEL_POLICY` 表、`channelPolicy()`、`channelPolicyText()`、`pickChannelPolicy()`，以及管理面板里的「通道策略」行 |
| 原生 `JsBridge` | `KEY_DL_POLICY`、`readDlPolicy()`、`getDownloadPolicy()` / `setDownloadPolicy()` 两个桥方法 |
| 原生 `DownloadChannels` | `POLICY_AUTO` / `POLICY_OFFICIAL` / `POLICY_OFFICIAL_FIRST` 三个常量与 `candidates(url, allowMirror, policy)` 三参重载 |
| 词条表 | `通道策略`、`镜像优先`、`官方优先（默认）`、`只走官方`、`通道策略已更新` 等 9 条 |

为什么能删：三档的区别只有「谁排前面」。排在后面不等于不走 —— 慢了照样换道，
所以档位真正省下的只是「先试直连」这一跳，却要用户先理解一套排序概念。
现在 `candidates(url, allowMirror)` 顺序固定：**官方直连打头，镜像按清单顺序兜底**；
直连 6 秒连不上、或出过数据后连续 3 拍低于慢阈值，就换到镜像，镜像再慢换下一条。
这与删掉之前的**默认档（官方优先）行为完全一致**，动过「镜像优先」的用户会回到默认顺序。

## 3. 验证

- 无头 Chromium（桩接口）：管理面板按钮为「恢复默认|新增通道|下载设置」、`data-dlset` 排在第三、
  body 顺序 `ch-tip | ch-acts | section | list | section | list`、设置区只剩测速样本 1 行、
  `#ch-pick` / `#ch-policy` / 「通道策略」字样全部消失；下载设置面板 3 行、两个框的写入与夹取正确
  （500 → 写入、3 → 1、5 → 32）；点选通道叠层打开，关掉后回到下载设置且副标题刷新成新通道名。
- 数字框位置用 `getBoundingClientRect` 核对：输入框左边缘在文字块右边缘之后（确实在右侧）。
- 全量 `node --check` 通过；`tools/verify-apk-web.py` 核对 32 个文件 0 问题。

---

# GitLite v1.2.77（通道清单落到面板最下方 + 换道刻度变成可调项）

> 两件小事，都是「这块界面对不上手感的」那一类：
> ① 通道管理面板里，通道清单原来夹在提示和设置行中间，按钮组还压在底栏，
> 想动清单得先滑过一整屏；现在按钮组挪到清单上方，清单落到最下方。
> ② 「通道策略」从三选一变成「三档 + 两个数字」：慢阈值、进度保护速度比例
> 都能在面板里改，改完下一拍就生效 —— 以前它们是编译期常量，只能重打包。
> 版本号 1.2.77 / versionCode 1002077。

## 1. 通道管理面板：按钮在上，清单在下

改前（从上到下）：提示 → **通道清单** → 设置（测速样本 / 选择下载通道 / 通道策略）→ 底栏按钮组。
清单是最长的块，却被夹在中间；「恢复默认」「新增通道」两枚按钮压在底栏，和清单隔着一整屏设置。

改后：提示 → **按钮组** → 设置三行 → **通道清单（最下）**。

- 按钮组从 `UI.sheet` 的 `foot` 挪进 `body`，新增 `.ch-acts` 样式（两枚按钮各占一半，去掉了底栏那条分隔线与底部安全区留白）。
- 事件绑定不变：`[data-add]` / `[data-reset]` 仍从 `#sheet-root` 里取，面板 body 属于同一棵树。
- 无头核对：`foot=false`、`acts` 内 2 枚按钮、DOM 顺序 `ch-tip | ch-acts | section | list | section | list`，清单行在「通道策略」之后。

## 2. 通道策略：三档 + 两个刻度

原来的「三档」只管**排序先后**（镜像优先 / 官方优先 / 只走官方），真正决定「多慢才算慢、什么时候换道」
的阈值写死在 `JsBridge` 里：`MIN_SPEED_BPS = 200KB/s`、`KEEP_GOING_SPEED_BPS = 慢阈值 / 2`。
用户那边的网各不相同，200KB/s 在百兆宽带下已经算废，而在几十 KB/s 的老宽带下可能是这条路能给的全部 ——
一路换下去只是白等。

现在「通道策略」是一个面板：

| 项 | 含义 | 默认 | 范围 |
| --- | --- | --- | --- |
| 档位（三选一） | 镜像优先 / 官方优先 / 只走官方 | 官方优先 | — |
| 慢阈值 | 连续 3 拍都低于它才换道 | 200 KB/s | 32 ～ 10240 |
| 进度保护速度比例 | 已下过半时，速度还高于「慢阈值 × 比例」就不换道 | 0.5 | 0.1 ～ 1 |

- 点档位**就地生效、不关面板**（勾选图标跟着换），因为改完策略往往还想顺手调刻度。
- 两个数字框在失焦 / 回车时校验：越界夹回范围并写回框里，不留「框里 50000、实际按 10240 跑」这种对不上的状态。
- 选档位只写 `setDownloadPolicy`，不再顺带写一遍阈值（多余的一次落盘已经去掉）。

## 3. 原生侧：常量变配置，四处口径统一

- `MIN_SPEED_BPS` → `DEFAULT_MIN_SPEED_BPS`（出厂值），新增 `sSlowBps` / `sKeepRatio` 两个可读写状态，
  存档在 `hub_prefs`（`dl_slow_bps` / `dl_keep_ratio`），进程启动时 `refreshDlTuning()` 读入。
- 新增桥方法：`getDlTuning()`（返回 `slowKb / slowBps / keepRatio / defaultKb / defaultRatio / minKb / maxKb`）、
  `setDlTuning(json)`（越界夹到范围内、落盘、立即生效）。
- 四处判定统一改用 `slowBps()` / `keepGoingBps()`：`watchTick` 的 DownloadManager 段、`watchTick` 的接管任务段、
  流式下载读循环、`slowToSwitch()` 内部的两道判断 —— 改刻度一处，三条下载路径同时生效。

## 4. 验证

- `tools/run-slow-sim.sh`（反射调真方法）：**15 / 15 通过**。新增 4 条覆盖「调成 500KB/s 后 300KB/s 判慢 / 600KB/s 不判慢 / 保护线仍按 500×0.5 生效 / 220KB/s 换道」，
  证明判定读的是存档值而不是常量，用例结束自动改回默认。
- 无头 Chromium（桩接口）：面板顺序、按钮绑定、策略点击不关面板、两个输入框的写入与夹取（500 → 写入，3 → 夹成 1，5 → 夹成 32）全部符合预期。
- 包内前端核对 32 个文件 0 问题。

---

# GitLite v1.2.76（慢判定补到三条下载路径 + 手动换道可循环）

> 「速度低于阈值却不换道」修掉了：慢判定原来只写在 DownloadManager 那条路径里，
> 而 GitHub 附件走的是自写流式下载、换过一次道之后又变成接管任务 —— 这两条路
> 完全没有速度判定。现在三类下载共用一个判定。
> 另外手动换道按钮在最后一条通道上也显示，点了回绕到第一条。
> 版本号 1.2.76 / versionCode 1002076。

## 1. 为什么「速度低于阈值」不换道

下载有三条执行路径，慢判定以前只覆盖第一条：

| 路径 | 谁在跑 | 慢判定（改前） |
| --- | --- | --- |
| DownloadManager | `DlTask` | ✅ `watchTick` 每拍算窗口速度 |
| 换道续传接管 | `ResumeTask` | ❌ 不在 `downloads` 表里，`watchTick` 根本看不到它（而且只有接管任务在跑时，`watchTick` 直接以「没有下载」退出） |
| 自写流式下载 | `StreamTask` | ❌ 读循环只管「连不上 / 报错」，速度再烂也一路下到底 |

而 GitHub 的 Release 附件**默认走流式下载**，换过一次道之后又转成接管 ——
于是用户看到一条 30KB/s 的下载，明明低于阈值，却永远不会换道。

## 2. 改法

- 新增 `slowToSwitch(now, firstDataAt, strikes, done, total, expected, speed)`：
  **三类下载共用这一份判定**（阈值、宽限期、连续拍数、进度保护都在里面，改一处三处生效）。
- `watchTick` 里补上接管任务那一段（速度取 `ResumeDownloader` 的进度回调 `t.bps`）；
  只要还有接管任务在跑，监控就不会退出。
- 流式下载在读循环里按秒采样（`st.bps`），慢到条件就抛 `速度太慢`，候选循环换下一条。
- 三处都遵守同一条规矩：**慢 ≠ 失败**。慢到要换、而后面已经没有别的通道时，
  `slowGiveUp` 置位，安静地下完 —— 以前这种情况会被当成「所有通道都试过了」
  直接判失败，一个下了六成的文件就这么被掐死。

## 3. 手动换道可以循环

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 最后一条通道上的按钮 | 不显示（`idx + 1 < size`） | **显示**（只要通道不止一条） |
| 点下去 | —— | **回绕到第一条**重新走 |
| 只有一条通道时 | 不显示 | 仍然不显示（点不动的按钮没有意义） |

自动换道不回绕（一条不剩就是真失败，绕回去只是把刚失败的路再走一遍），
手动换道回绕 —— 那是用户自己的判断：「这条现在不快，从头再试一圈」。

## 4. 实测

- `tools/run-slow-sim.sh`：把当前 `JsBridge.java` 编译出来，用反射调**真正的**
  `slowToSwitch()` 跑 11 个场景 —— 好通道不换、慢 30KB/s 第 1/2 拍不换、
  第 3 拍且过了宽限期换、宽限期内不换、没出首字节不换、过半且 150KB/s 不换（保护）、
  过半但 80KB/s 换、过半但总长未知换、正好阈值不换、用 `expectedBytes` 算进度也走保护。
  **11 通过 / 0 失败**。
- 无头 Chromium（桩桥）：最后一条通道上的条目也有 2 个操作位、点了发出
  `{"action":"switch","id":-1}`；只有一条通道的条目仍是 1 个操作位。
- `:app:compileReleaseJavaWithJavac` 通过；`tools/verify-apk-web.py`：核对 32 个文件，0 个问题。
- 包信息 `com.githublite.app` versionName 1.2.76 / versionCode 1002076，APK 1 225 281 字节，
  SHA-256 `e52a5dbb…d890a7fa`。

# GitLite v1.2.75（下载列表显示实时速度 + 手动换道）

> 下载管理页的进行中条目后面多一段实时速度（每秒刷新），取消按钮左边多一个
> 「更换通道」按钮，点了当场换到下一通道，不用等阈值。
> 版本号 1.2.75 / versionCode 1002075。

## 改了什么

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 条目副标题 | 百分比 · 已下/总 · 通道名 | 百分比 · 已下/总 · **实时速度** · 通道名 |
| 速度来源 | DownloadManager 任务没有速度；流式任务报的是 `done/elapsed`（**全程平均**，通道变慢了还在显示开头的漂亮数字） | 统一 `SpeedMeter` 按拍采样（喂累计字节、每 300ms 最多出一拍，三次滑动平均压跳动），三类任务（DownloadManager / 换道接管 / 流式）都走这一份 |
| 刷新节奏 | 800ms | **1000ms**（速度要「每秒一变」，这个页面只在打开时跑，多 200ms 开销可忽略） |
| 列表操作 | 只有「取消下载」 | 取消左边多「更换通道」（`sync` 图标）；**只有还剩别的通道才显示**，没下一条时按钮直接不出现 |
| 手动换道 | 无 | 点了当场换，不等「连不上 6 秒 / 连续 3 拍慢 / 卡死」那些阈值 |

## 三类任务怎么换

| 任务 | id | 换法 |
| --- | --- | --- |
| DownloadManager（`DlTask`） | > 0 | 置 `switching`（先挡住 watchTick，避免和自动判定各换一次）→ 后台跑现有的 `switchChannel(t, "手动换道")`，已下的部分照旧尝试接管 |
| 换道接管（`ResumeTask`） | −1、−2… | 掐掉接管线程、从表里摘掉，交给原任务 `resumeTakeoverFailed` 接着走**下一条**候选 |
| 自写流式（`StreamTask`） | ≤ −2 000 000 | 置 `switchReq` 并 `disconnect()` 当前连接（通道真卡住时 read 会一直等到 45 秒超时，不打断的话点了像没反应），读循环抛出 → 候选循环换下一条 |

## 顺带修的

- `StreamTask` 的 `speed()` 是全程平均，已删除，改用 `SpeedMeter`；`app.js` 里那份私有的
  `fmtBps()` 也并入 `U.speed()`（同一个格式化不写两遍，小数位/取整规则不会再走岔）。
- 流式下载记住「当前是第几条候选」（`candIdx` / `candCount`），`sw` 字段由原生算：
  还剩几条可换由原生说，前端不猜。
- 手动换道不计成失败：`switchReq` 引起的异常按「已手动更换通道」记账，
  「连接已关闭」这类内部异常名不会出现在用户面前。

## 实测

- 无头 Chromium（桩桥）：三条任务 → `50% · 20.0 MB / 40.0 MB · 3.4 MB/s · 加速4`（2 个操作位、
  换道在取消左侧）；速度 0 的条目**不显示** `0 B/s`；没有下一条的任务只有 1 个操作位、无换道按钮；
  点换道发出 `{"action":"switch","id":-2000001}`；2.1 秒内轮询 2 次（=1 秒一拍）。
- 选择下载通道面板仍正常（`1.2 MB/s` / `2.0 KB/s`），`U.speed` 对 0 返回空串。
- `:app:compileReleaseJavaWithJavac` 通过；`tools/verify-apk-web.py`：核对 32 个文件，0 个问题。
- 包信息 `com.githublite.app` versionName 1.2.75 / versionCode 1002075，APK 1 224 453 字节，
  SHA-256 `962eb706…f80958cab7`。

# GitLite v1.2.74（慢判定改成「首字节后 3 秒起判、连续 3 拍低于 200KB/s」）

> 换道的慢阈值从 15KB/s 抬到 200KB/s，宽限期 2 秒 → 3 秒，连续命中 2 拍 → 3 拍；
> 进度保护从「已下 1MB」改成「已下过半」。版本号 1.2.74 / versionCode 1002074。

## 改了什么

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 慢阈值 `MIN_SPEED_BPS` | 15KB/s | **200KB/s** |
| 起判时刻 `GRACE_MS` | 首字节到达后 2 秒 | **3 秒**（刚出首字节那几秒还在慢启动，太早计慢会误杀好通道） |
| 连续命中数 `SLOW_STRIKES` | 2 拍 | **3 拍**（阈值抬高后单拍掉下去的概率变大，2 拍会被抖动牵着走） |
| 进度保护 | 已下 ≥ 1MB 且速度 ≥ 15KB/s÷4（3.75KB/s）就不换道 | 已下 **> 50%** 且速度 ≥ 200KB/s÷2（**100KB/s**）就不换道 |

于是换道最早发生在**首字节到达后约 6 秒**（3 秒宽限 + 3 拍 × 1 秒监控间隔），
条件是一直低于 200KB/s。卡死（一个字节都不进 5 秒）和连不上（6 秒无首字节）
仍然各自独立判定，不受这条限制。

## 百分比从哪来

分母优先取 DownloadManager 报的总长（`COLUMN_TOTAL_SIZE_BYTES`，服务端真实回的
Content-Length），没有再退回发车前 HEAD 探到的 `expectedBytes`。两者都没有
（分块传输、服务端不给长度）时算不出百分比，**不做**进度保护 —— 算不出还硬护，
等于让用户在一个下不完的通道上无限等，比换道重下糟得多。

## 实测

- `:app:compileReleaseJavaWithJavac` 通过；`tools/verify-apk-web.py`：核对 32 个文件，0 个问题。
- 包信息 `com.githublite.app` versionName 1.2.74 / versionCode 1002074，APK 1 222 857 字节，
  SHA-256 `edbe9699…b21d6da9`。

# GitLite v1.2.73（换道更快、少了三条不该留的路）

> 下载换道判定收紧到 6 秒，去掉「通道冷却 10 分钟」和「未 Star 限速」两条路，
> 顺手把自研下载器里只为限速而存在的代码全部删掉。
> 版本号 1.2.73 / versionCode 1002073。

## 四条改动

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 「这条通道连不通」判定 | 发车 10 秒还没有第一个字节才换道 | **6 秒**。真能连上的通道握手 + 302 一般在 1~3 秒内就出字节；拖过 6 秒的基本是死链或被墙 |
| 通道冷却 | 同一条镜像连续失败 3 次 → **10 分钟**不进候选链 | 整套删除。失败本来就是「这一次不行」，下次照样给它机会 |
| 未 Star 限速 | 保留着 `startThrottledDownload` / `fallbackToDirect` 一整套，只是门槛随上游仓库名一起删了，永远没人调 | 整段删除，连带删除前端那段已经没人用的「提速卡片」样式 |
| 自研下载器 | `ThrottledDownloader`，同时兼「限速」和「换道续传」两个职责 | 改名 `ResumeDownloader`，**只留续传接管**；限速常量、控速 sleep、定时断流、`start()` 入口、`sweepStale` 全部删除 |

## 为什么留着这个「自研下载器」不删

系统 DownloadManager **无法续传**：带 Range 头只会让服务端回「剩余那一段」，
而它把这一段当成整个文件写进新文件（分区存储下遇到同名还会改名成 `xxx(1).apk`），
绝不追加到已下了一半的那份上。所以换道要保住进度，只能自己以 append 打开 `.part`
从偏移接着写 —— 这就是 `ResumeDownloader.resume()` 唯一的用途，
上层入口是 `startResumeTakeover`。不参与「未 Star 限速」之后它依然被换道链路调用，
**不是冗余**（本轮先查了这一条再动手）。

## 接管失败不再「断在半路」

原来换道接力失败会**退回直链再起一条平行的下载**（那是「未 Star 限速」的兜底）。
限速那条路删掉之后，这里改成：接管失败 → 丢弃 `.part` → 指针推到**下一条通道** →
重新交给正常下载链路；一条不剩时才按失败收尾。用户不会因为「换道 + 接力失败」
这份下载就凭空没了。

## 顺带修好的两处「口径不一致」

- 换道接管任务的进度上报里，通道名原来硬编码成「限速」；现在按任务实际的地址
  解出真名（直连 / 具体哪条镜像）。
- `CONNECT_LIMIT` 的注释还写着「15 秒」，与代码里的 10 秒不符 —— 一并改对，现在是 6 秒。

## 实测

- `:app:compileReleaseJavaWithJavac` 通过；`tools/verify-apk-web.py`：核对 32 个文件，0 个有问题。
- 包信息 `com.githublite.app` versionName 1.2.73 / versionCode 1002073，APK 1 222 685 字节，SHA-256 `55ba730f…d36cbab8`。

# GitLite v1.2.72（翻译过程中不再「中文变回英文」）

> 页面翻译时，原文和译文会来回切换 —— 这一版把那个「切回去」的窗口关上了。
> 版本号 1.2.72 / versionCode 1002072。

## 现象是怎么来的

仓库页有缓存时本来就要画两遍：先拿缓存铺一屏，接口回来再整块重画一遍。
第二遍是 `host.innerHTML = …`，屏幕上每个文字节点都是**新的**，内容还是英文。
译文虽然早就躺在本地缓存里，可是要等 MutationObserver 那一拍（260ms 才收手）
重新扫一遍节点、重新查缓存、重新写回去 —— 这中间的几百毫秒，用户看到的就是
「中文闪回英文，一会儿又变回中文」。列表翻页、切页签、README 二次渲染同理。

## 改了什么

| 项 | 改法 |
| --- | --- |
| 新节点进来那一刻 | `MutationObserver` 回调里**同步**把缓存里的译文写回去（`reapplyAdded` → `fillCache`）。回调跑在「DOM 改完、浏览器绘制之前」，所以那一帧根本没人看见英文 |
| 回放查缓存 | 补查共享 key（`*\|lang\|hash`）。以前只查 `engine\|lang\|hash`，而默认引擎是「自动选择」，对不上任何一家 —— 这段回放逻辑等于从来没生效过 |
| 整块被重画后的兜底一拍 | 不再把它当「换页」处理（原来会 `resetState` 再等 300ms 首屏延迟），改为就地 `fillCache` + 立刻补翻剩下的真新段 |
| 关掉翻译时 | 回放一并停手：关掉就该看原文，不能因为页面刷新又把中文贴回来 |

## 实测（无头 Chromium，桩引擎）

- 同内容重画：重画那一刻就是中文，**新请求 0**（全部命中缓存）。
- 一条命中 + 一条全新：缓存那条立刻中文，新的那条从 260ms+300ms 缩到 **约 200ms** 内出中文。
- 600 段文档整块重画：600 段在**绘制前**全部回填，新请求 0；连着重画 5 次仍 600/600。
- 关掉总开关后重画：保持英文，不回贴中文。
- 还原原文 / 重新翻译：状态正确，无残留。

# GitLite v1.2.71（看门狗 10 秒、失败记账窗口 5 分钟、选择面板去掉括号说明）

> 三处小调整，都是上一版参数的再收紧：看门狗 30s → 10s；
> 「失效引擎」记账窗口 10 分钟 → 5 分钟；「选择翻译引擎」列表里只留引擎名，
> 百度与 MyMemory 后面那串括号说明拿掉。
> 版本号 1.2.71 / versionCode 1002071。

| 项 | 原 | 现 |
| --- | --- | --- |
| 看门狗 `busy` | 30s | **10s** |
| 失败记账窗口 `FAIL_WINDOW` | 10 分钟 | **5 分钟** |
| 选择面板里的引擎名 | `百度翻译（需填 APP ID 与密钥）` / `MyMemory（兜底，有日限额）` | `百度翻译` / `MyMemory` |

看门狗 10 秒的依据：整页翻完实测 2 秒级，10 秒还没收尾就是真卡了；比它更早的
逐批失败仍由 `REQ_TIMEOUT` 8s 与海外闸门 2.5s 处理。失败记账窗口缩到 5 分钟，
是因为「这家刚才不灵」这件事的半衰期很短 —— 网络抖过就过去了，记太久反而
在提示里反复点名一家已经不坏的引擎。

选择面板里只写短名：没填 Key 也能选、选了就真去请它，缺什么由失败提示点名；
配额多少、要不要 Key，去「翻译引擎管理」看（那块面板仍保留完整说明，配置信息
该在配置的地方）。

**验证**（无头 Chromium）：选择面板 5 项为
`翻译引擎管理 / 自动选择 / DeepL API / 百度翻译 / MyMemory`，无括号；
管理面板仍显示完整说明。包内前端 32 文件 0 问题、词条零死键。

# GitLite v1.2.70（「失效引擎」提示回归但限频；翻译超时收紧，卡住的批次更早改派）

> 上版把失败提示删得太干净了 —— 用户要知道是哪家不好用。现在提示回来了，
> 但按引擎记账、按间隔限频，不唠叨。同时把三道超时一起收紧，
> 一批里个别字段卡住时，不再陪着等满 15 秒才换人。
> 版本号 1.2.70 / versionCode 1002070。

**1. 「失效引擎」提示回来，但会自己闭嘴**

按引擎记「近 10 分钟失败几次」，一页翻完点一次名；提示本身限频：
首次立刻弹，之后每被抑制一次间隔翻倍（1 分钟 → 15 分钟封顶），
有一轮全胜（零失败批次）就复位。反复挂的那家会带次数 ——
`失效引擎：DeepL API（2 次），已自动换下一个`。

两个点名时机：整页换引擎时；以及「翻出来了但过程中有批次换了引擎」时
（否则用户只会觉得这页有点慢，不知道是谁在拖后腿）。

**2. 三道超时收紧**

| 项 | 原值 | 现值 | 为什么 |
| --- | --- | --- | --- |
| `REQ_TIMEOUT`（单请求） | 15s | 8s | 正常响应国内 200~800ms、海外 1~2s；15 秒纯属「等到确定没救」 |
| 海外引擎专属闸门 | 3s | 2.5s | 撞门即判这一批失败，立刻交下一家 |
| `PROBE_TIMEOUT` | 5s | 4s | 首屏在等它 |
| 看门狗 `busy` | 45s | 30s | 只兜「永远不回」，逐批失败由上面两道管 |

顺手补上一个真 bug：`runOn` 里一直判断 `engine.timeoutMs`，但**从没给任何引擎
赋这个值**，那道专属闸门其实一次都没关过闸 —— DeepL 在国内挂起要等满 15 秒。
现在 DeepL 带 `timeoutMs: SLOW_TIMEOUT`。

另外把闸门错误从 `"引擎无响应（" + label + '）'` 改成整句模板
`引擎无响应（{name}）`：英文界面下原来会出现 `Engine did not respond (DeepL API）`
这种半角开头、全角结尾的括号。

**验证**（无头 Chromium + 桩接口，DeepL 请求永不返回）

| 场景 | 结果 |
| --- | --- |
| DeepL 挂起、MyMemory 可用 | **2.5 秒**改派并翻完（原来要等 15 秒），提示「失效引擎：DeepL API，已自动换下一个」 |
| 连续 3 轮全失败（60 秒内） | 只弹一次提示，后续被限频挡掉 |
| 完成提示 | `已翻译 2 段 · 2.5s · MyMemory` —— 耗时是真实秒数、引擎是真干活的那家 |
| 包内前端 | 32 文件 0 问题；词条表零死键 |

# GitLite v1.2.69（失败静默自愈：不再说「没有可用的翻译引擎」，引擎永不被自动停用）

> 三条：删掉「所有引擎都失败」的提示；失败的段自动改派别的引擎，而挂过的那家
> 继续参与这一页剩下的内容和下一页；清掉一批遗留的翻译提示与死词条。
> 版本号 1.2.69 / versionCode 1002069。

**1. 不再弹「没有可用的翻译引擎」**

这条提示说不了原因，也给不出下一步 —— 真挂了的时候反复被它打断更烦。
现在整页没翻成时**一声不响**：页面留在原文，后台照常排队重试
（1.2s / 2.5s / 5s / 8s / 12s 五轮）。真要用户做什么，唯一有用的是「等一会儿」，
而那不需要一条提示。降级那一跳的「失效引擎：…，已自动换下一个」也一并删了。

**2. 引擎永不被自动停用，失败的段改派别家**

原来有四个条件能把引擎挡在池外，叠起来能把池子掏空 —— 同一页里
「A 挂了 → B 刚被划掉 → 一个能用的都不剩」：

| 机制 | 原行为 |
| --- | --- |
| `badUntil` | 整轮失败后 5 分钟不进池 |
| `probeFailUntil` | 探测失败 3 分钟内不再探测 |
| MyMemory 配额冷却 | 确认额度耗尽后 30 分钟～6 小时不进池 |
| 海外引擎准入 | 最近没探通过就不进池 |

四个整套删除（含 `markBad` / `isBadNow` / `clearBad` / `probeBlocked` /
`probeFailed`）。现在池子里只有两个条件：用户亲手停用（`isOff`）与压根没法发请求
（要 Key 的没填 Key）；用户手动点名的引擎连后者都不看。

失败只影响**那几批**：整页没翻成时记下这家（`state.badEngine`），
它在池里**垫到最后**而不是被清出去 —— 失败的段换人接，别的段它照样分得到活；
换页即重置。历史教训保留成**排序**（海外没探通的、刚撞配额的排后面），
`poolRank()` 一个函数讲清，不再是四处散落的排除条件。

**3. 清掉遗留的翻译提示与死词条**

- 看门狗那条「翻译卡住了，长按图标可以换引擎」→「翻译卡住了，稍后会自动重试」
- 删掉无读者的 `state.failList` / `state.lastErr`（只为已删的提示记账）
- 全量扫了一遍词条表，删掉 21 条没有任何引用的死文案：`翻译管理`、
  `引擎都不可用，暂时显示原文；长按图标可换引擎`、`可改用自动选择或其他在线引擎`、
  `已保存，马上用新接口重翻本页`、`缓存秒出`、以及「关于翻译」面板的残句、
  已下线的精选列表/测速样本提示等

**顺手修的假标签**：完成提示原来把池子里的 primary 当引擎名 —— 降级之后
经常出现「页面上是 MyMemory 翻的，提示却写 DeepL API」；`state.ms < 100`
还会把它说成「缓存秒出」。现在按引擎累计实际翻出的段数（`state.used`）点名：
一家写了写那家，几家分工写「多引擎协作」，耗时一律给真实秒数。

**验证**（无头 Chromium + 桩接口）

| 场景 | 结果 |
| --- | --- |
| 全部引擎 500 | 只有「正在翻译 N 段…」，无任何失败提示 |
| DeepL 500、MyMemory 可用 | 「已翻译 N 段 · 0.1s · MyMemory」—— 点名的是真干活的那家 |
| 包内前端 | 32 文件 0 问题；`node --check` 全通过 |

# GitLite v1.2.68（云速相关整段删除、翻译菜单去掉「关于翻译」、通道两处改名）

> 三条：把上一版「云速的模板拼法留着」那半句彻底删干净 —— 模板型通道从
> 原生到前端一行不剩；翻译长按菜单里的「关于翻译」删掉（内容是三年前写的，
> 引擎清单早已不是那样）；「通道管理」两处改名，读起来像一句话。
> 版本号 1.2.68 / versionCode 1002068。

**1. 云速（jsdelivr 模板通道）整段删除**

上一版只把云速从内置清单里拿掉，模板拼法留着「哪天自己加回来还能用」。留下的代价是：
`TEMPLATED` / `isTemplated` / `templatedUrl` / `buildUrl` / `scopeOf` / `appliesTo`
一套判断散在下载、候选链、测速、面板四处，每处都要问一次「这条是不是只代理仓库文件」，
前端还要渲染「仅仓库文件」标签和「不适用」状态 —— 而清单里已经没有这种通道了。

现在删到底：

| 位置 | 改动 |
| --- | --- |
| `DownloadChannels` | 删 `TEMPLATED`、`isTemplated`、`templatedUrl`、`buildUrl`、`scopeOf`、`appliesTo` |
| 候选链 | 一律 `c.prefix + url`，没有「拼不出来就跳过」这条分支 |
| `measureChannel` | 删 raw 靶标分支与 `PROBE_TARGET_RAW`，所有通道都拿同一个样本测 |
| 面板数据 | `channelsJson` / `channelItem` 不再输出 `scope` |
| 前端 | 删「仅仓库文件」标签、「不适用」状态、面板里那两句说明 |

用户自己加回来的前缀照样能用 —— 按「前缀 + 原地址」拼，行为可预期。

**2. 翻译长按菜单去掉「关于翻译」**

那个面板里写的是「顺序、开关在设置 → 翻译管理」，而设置页那一行上一版已经改名；
引擎清单也早就只剩三家。与其维护一份总是过期的说明，不如删掉 —— 长按菜单现在六项：
自动翻译开关、重新翻译本页、翻译成、选择翻译引擎、清空译文缓存、重置引擎状态。

`about()` 函数与它专用的 11 条词条一并删除。

**3. 通道两处改名**

| 位置 | 原名 | 现名 |
| --- | --- | --- |
| 设置页那一行 | 通道管理 | 下载通道管理 |
| 面板里那一行 | 下载通道 | 选择下载通道 |

面板标题跟着叫「下载通道管理」，选择面板标题叫「选择下载通道」—— 入口、面板、标题三处
同一个说法，不再出现「点通道管理进到下载通道」这种断句。旧的两条词条已删。

**验证**（无头 Chromium，桩接口）

| 项 | 结果 |
| --- | --- |
| 翻译长按菜单 | 6 项，无「关于翻译」 |
| 设置页 | 行名 `Download channels`，副标题 `Auto (policy order, switch on stall) · 2 total` |
| 点进去 | 面板标题 `Download channels`，内含 `Choose download channel` 一行，无旧「Download channel」 |
| 编译 | `compileReleaseJavaWithJavac` 通过（无残留引用） |
| 包内前端 | 32 文件，0 问题 |

# GitLite v1.2.67（失败提示改名「失效引擎」、选择面板加管理入口、设置页那一行改入口）

> 三条：翻译失败的提示统一成两句 —— 一家都没剩就说「没有可用的翻译引擎」，
> 某家挂了就说「失效引擎：A、B，已自动换下一个」；「选择翻译引擎」面板最上方
> 新增「翻译引擎管理」入口；设置页的「翻译管理」整行换成「选择翻译引擎」。
> 版本号 1.2.67 / versionCode 1002067。

**1. 失败提示只留两句**
以前同一件事有三种说法：「翻译失败：（DeepL API：未填写 Key；MyMemory：配额已用完）」
「「DeepL API」不可用（…），自动换下一个引擎…」，最后还可能把 MyMemory 的配额说明
再接在后面 —— 一条黑底提示挤三四句，读的人只想知道「还能不能翻、现在是谁在翻」。

现在按结局分两句：

| 情况 | 文案 |
| --- | --- |
| 一家都没剩 | `没有可用的翻译引擎` |
| 某一家（或几家）挂了，已经换下一家 | `失效引擎：DeepL API、百度翻译，已自动换下一个` |

引擎名用短名、去重、按失败先后排列，不带原因 —— 缺 Key 还是限流，用户在这个瞬间
修不了，写上去只是噪音。终局那条也顺手瘦身：不再把 `翻译失败：` 前缀和配额说明
叠在「没有可用的翻译引擎」前面。`noEngineTip()` 与它专用的四条词条（`{names} 未填写 Key`、
`{names} 暂不可用`、`没有可用的翻译引擎：{list}`、`，请检查网络后重试`）一起删掉。

**2. 「选择翻译引擎」面板第一项是「翻译引擎管理」**
引擎排序、停用、填 Key 都在管理面板里，而入口以前只挂在设置页 —— 用户刚在长按菜单里
换完引擎，想改顺序得先退出、进「我的」、进设置。现在选择面板顶部就有这一项，
用一条分隔线和自己隔开，免得看起来像第 0 个可选引擎；点它直接进管理面板，
返回后仍停在这块面板的上一层。

`UI.choose` 顺带支持 `'-'` 分隔线（`UI.menu` 早就有），两处菜单的写法终于一致。

**3. 设置页那一行改成「选择翻译引擎」**
`翻译管理` 这行原来直通管理面板，副标题写「自动优先 DeepL API · 停用 1」。现在：
标题改「选择翻译引擎」，点进去是选择面板（管理入口在它第一项）；
副标题跟着当前状态走 —— 手动钉了一家写「已选 DeepL API」，跟着自动协作才写
「自动优先 DeepL API」，停用数照旧缀在后面。

**4. 顺手修的一个静默参数**
`applyEngine(k, tip)` 无条件 `toast(tip)`，少传一个参数时 `UI.toast` 会把 `undefined`
当空串吞掉：不报错、不显示，调用方却以为自己提示过了。改成 `if (tip) toast(tip)`。

**验证**（无头 Chromium，桩接口）

| 项 | 结果 |
| --- | --- |
| 选择面板 | 5 项：管理 / 自动 / DeepL API / 百度翻译 / MyMemory，管理项后带分隔线 |
| 点第一项 | 进「翻译引擎管理」，列出 3 行引擎 |
| 设置页那一行 | `Choose engine　Auto, first DeepL API`，点开是选择面板，无旧「翻译管理」字样 |
| 全引擎失败 | 只弹 `没有可用的翻译引擎` |
| 单家失败后换家 | 弹 `失效引擎：DeepL API - switched to the next one` |

# GitLite v1.2.66（清缓存不碰引擎 Key、内置通道只剩两条、翻译菜单与失败提示重做）

> 五条：清除缓存不再抹掉已填的翻译引擎 Key；移除内置的云速通道、加速5、加速14；
> 引擎顺序改为 DeepL → 百度 → MyMemory，未填 Key 的引擎也进菜单并能真的参与翻译，
> DeepL 名称去掉括号；长按菜单去掉「翻译引擎管理」与「关闭翻译并还原」，
> 「翻译引擎」改名「选择翻译引擎」；翻译失败的提示点名失效引擎。
> 版本号 1.2.66 / versionCode 1002066。

**1. 清除缓存不再动引擎 Key**
白名单原来只护着 DeepL 的 Key 与域名，百度那对 `gh_tr_baidu_appid` / `gh_tr_baidu_key`
是漏的 —— 点一次清缓存，百度引擎就得重新去开放平台翻记录。现在两对 Key 一起保留：
它们是用户自己申请、自己填的凭据，不是「用起来才产生的数据」。接口缓存、译文、
图片、安装包照旧清。

**2. 内置通道只剩两条**
移除 `云速通道`（fastly.jsdelivr.net）、`加速5`（gh.noki.icu）、`加速14`（proxy.vvvv.ee），
只剩 `云析通道` 与 `加速4`。用户存档里被下架的内置条目会在下次启动时按出厂清单过滤掉，
自建通道不受影响；云速的模板拼法没删，自己把 `fastly.jsdelivr.net` 加回来时仍按它拼。

**3. 引擎顺序与菜单**

| 项 | 改前 | 改后 |
|---|---|---|
| 默认顺序 | MyMemory → DeepL → 百度 | **DeepL → 百度 → MyMemory** |
| DeepL 名称 | `DeepL API（需填 Key，每月 50 万字符免费）` | `DeepL API` |
| 未填 Key 的引擎 | 菜单里带「（未填 Key）」，选了不生效 | 照常列出、**选了真去请它** |

顺序换新时清一次旧存档里的顺序（一次性标记 `gh_tr_order_v2`），之后用户自己挪的照样生效。
「选了不生效」的根因是 `planPool` / `ensureEngine` 都要求 `isReady()`，而没填 Key 时
它就是假 —— 现在只看「没被停用」：选谁就真发请求，缺 Key 由它自己报错，然后照常换下一家。

**4. 长按菜单收口**
去掉「翻译引擎管理」与「关闭翻译并还原」两项；「翻译引擎」改名「选择翻译引擎」。
引擎管理（排序 / 停用 / 填 Key）入口保留在设置页的「翻译管理」，不再有两处。

**5. 失败提示点名引擎**
一条都没翻出来时，从「引擎都不可用」改成逐家报状态：
`没有可用的翻译引擎：DeepL API、百度翻译 未填写 Key；MyMemory 暂不可用 · 暂时显示原文…`
单家失败时也不再拼中文括号：`「DeepL API」不可用（DeepL API key is not set），自动换下一个引擎…`。

**顺手修掉的两个真 bug**（都是这次验证时撞出来的）
- **重试链自我繁殖**：「全军覆没 → 重来一次」与「换下一家引擎」两跳互相丢参数，
  全挂时一次翻页能在几十秒内打出几百次请求，界面上却没有任何提示。现在两跳都把
  `noRetryAll` 带过去，后台补翻还加了「重试链只挂一层」的闸。
- **终局失败静默**：降级链后面的几跳是 silent 的，最后真失败时一声不响，页面停在英文。
  现在每轮失败必有一次提示（`failShown` 去重），且这是 7 秒的长提示。

**验证**（无头 Chromium + 桩接口）
顺序为 `["deeplapi","baidu","mymemory"]`，旧存档顺序被迁移；长按菜单 7 项、无「引擎管理」/
「关闭翻译并还原」；引擎菜单三项，名称无括号；手动选未填 Key 的 DeepL → 提示点名 DeepL 与原因；
全部失败 → 一次终局提示，`seq` 稳定在 10（不再几百次）；清缓存后百度 / DeepL 的 Key 仍在、
搜索历史被清；`DownloadChannels.defaultList()` 输出 `云析通道 / 加速4` 两条。包内前端 32 文件 0 问题。

# GitLite v1.2.65（文件操作菜单合并、复制 Raw 链接、文案对齐）

> 四条：仓库页文件操作菜单新增「复制 Raw 链接」；原「复制」改名「复制内容」、原「下载」改名「下载文件」；
> 文件/文件夹长按菜单与文件内容页右上角 ⋯ 合并成同一个「文件操作」菜单；两个入口都保留，
> 条目按目标类型（文件 / 文件夹）自动裁切。
> 版本号 1.2.65 / versionCode 1002065。

**1. 一个菜单，两个入口**
以前是两份各写一遍的实现：目录里长按一行出一套条目（打开 / 下载 / 重命名 / 移动 / 删除），
文件内容页右上角 ⋯ 又出一套（编辑 / 复制 / 下载 / 分享）。同名的「下载」在两处的行为还不一样 ——
前者走带令牌的统一下载入口，后者直接调桥；哪天改一处忘另一处，就成了两套口径。
现在只有一个 `fileOpsMenu()`：仓库页文件行的长按、文件内容页右上角的 ⋯ 都调它。

**2. 新增「复制 Raw 链接」**
复制 `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>`，粘贴到浏览器 / 下载器 /
别的工具里都能直接用。只给文件；文件夹没有 Raw 地址可复制。

**3. 两处改名**

| 位置 | 原名 | 现名 |
|---|---|---|
| 菜单 | 复制 | 复制内容 |
| 菜单 | 下载 | 下载文件 |

「复制」「下载」都太笼统 —— 同一屏里还有复制链接、复制 SHA、下载 ZIP，叫清楚哪个复制的是正文、
哪个下载的是这个文件。

**4. 条目按目标类型自动裁切**

| 目标 | 条目 |
|---|---|
| 列表里的文件 | 打开 / 复制内容 / 复制 Raw 链接 / 下载文件 / 分享 / 重命名此文件 / 移动（修改路径）/ 删除此文件 |
| 列表里的文件夹 | 打开 / 下载（暂不支持整个目录，置灰）/ 重命名此文件夹 / 删除此文件夹 |
| 正在看的文件 | 编辑（有写权限时）/ 复制内容 / 复制 Raw 链接 / 下载文件 / 分享 / 重命名此文件 / 移动（修改路径）/ 删除此文件 |

- 「打开」只在列表里有 —— 已经在看这个文件时，它没有意义。
- 「编辑」只在文件内容页有 —— 就地改字需要一个渲染容器。
- 「移动（修改路径）」只给文件，与网页版一致（文件夹要换位置就改路径前缀）。
- 从列表里点「复制内容」时按需去取原文（显示加载中）；在内容页则直接用手里那份，不再白跑一趟。
- 在内容页删除成功后自动退回该文件所在的目录 —— 文件没了，停在这一页没有意义。

**验证**（无头 Chromium，桩接口）
文件页 ⋯ 出 8 项、无「打开」；列表文件 8 项、含「打开」；列表文件夹 4 项；
点「复制 Raw 链接」剪贴板得到 `https://raw.githubusercontent.com/o/r/main/src/a.js`；
列表里点「复制内容」取回 `line1\nline2` 并复制。

# GitLite v1.2.64（下载页去图标、测速不再被直连绑死、样本换成自己的 speed-test.txt）

> 四条：下载管理列表项左侧图标全去掉；通道测速改成「直连 + 所有通道都取不到」才判样本丢失；
> 默认样本换成 `speed-test.txt` 并删掉备用样本；下载不再用样本成绩排通道，判定间隔收紧。
> 版本号 1.2.64 / versionCode 1002064。

**1. 下载管理：列表项左侧的圆形徽标全删**
进行中那行的「下载」图标、历史那行的对勾 / 叉号，连同只服务它们的 `.dlh-ico` 样式一起删掉。
现在两行都直接从文件名与描述起头，视觉上不再有两个不同的左边距。

**2. 测速不再被「直连不通」绑死**
原来的流程是：开测前先用**直连**对样本发一个 1 字节请求，探不到就把本轮结果整体作废 ——
于是国内很多直连 GitHub 不通的网络下，明明每条镜像都能下，面板却一片「无法测速」。
测速是拿通道去量尺子，不是拿直连去量尺子。现在：
- 开测前不再预探，直接把样本地址派给每一条通道（含直连）；
- 一轮跑完后，**直连和所有通道都没读到任何一个字节**，才把 `targetOk` 置假；
- 只要有一条读到过数据，其余测不出来就是那条通道自己的事，不牵连样本。

**3. 默认样本换成自己的 speed-test.txt，备用样本删光**
`https://github.com/lhj3432/Gitlite/releases/download/v1.2.21/speed-test.txt`
（固定 tag，不再随版本号变化；已确认线上 200 可下载）。原来挂的 cli/cli、jq、git 源码包三条
备用全部移除 —— 有备用时「主样本早没了也照样出一片数字」，反而掩盖问题。
云速（jsdelivr）那条仍需一个 raw 类地址（它只代理仓库文件，Release 附件必然 404），保持不变。

**4. 下载选道不再参考样本成绩 + 判定收紧**
- `candidateUrls()` 里「自动」不再用测速结果挑起步通道：样本是几十 KB 的文本，和真实要下的
  几 MB 包不是一回事，按它起步经常「起步就卡，再换道」。现在一律按策略顺序起步，靠过程判。
- 「自动（最快）」这个档位名也改成「自动（按策略换道）」，不再暗示它会挑最快那条。
- 监控间隔 1.5s → **1s**，出数据后的判慢宽限 3s → **2s**，半路卡死 8s → **5s**，
  连首个字节都拿不到 15s → **10s**。等一条错通道的时间大致砍掉三分之一到一半。

验证：`gradle :app:assembleRelease` 通过（javac 无报错），包内前端 32 文件 0 问题；
无头 Chromium 打开 `/downloads` 实测两行 `dlh-ico` 数量为 0、文案与进度正常；
通道管理面板样本行显示「默认（本项目的测速样本 speed-test.txt）」、通道选单显示「自动（按策略换道）」。
# GitLite v1.2.63（弹层改成真正的分层：确认框/新建框叠在面板上，关掉就回到面板）

> 上一版用「删完重开面板」绕开了被弹回仓库页的问题，但重开等于把面板销毁重建：
> 会先闪一下仓库页、列表和滚动位置全丢、还多一次请求。根子在于 `UI.sheet`
> 只有一个槽位。这一版把它改成层级弹层。
> 版本号 1.2.63 / versionCode 1002063。

**怎么分层**：`UI.sheet` 现在把每次调用叠成一层（`.sheet-layer`）。
**DOM 里只保留最上面那一层**，下面几层摘下来押在栈上，关掉上层时原位插回。
这个「只留一层」是刻意的：全仓五十多处 `onMount` 都是
`document.getElementById('#xxx')` / `root.querySelector('.xxx')` 这种全局查找，
两层同时在场就会命中下层同名节点，等于每个调用点都要改；只留一层就不用动调用方。
下层面板的 DOM 一直活着，滚动位置、已渲染列表、挂上的监听都在，回来是现成的。

**连带修的几件事**：
- `closeSheet()` 只关最上面一层（等于一次返回键）；`Esc` 也只关最上面一层，
  否则一次按键会把叠着的几层一起关掉。
- 关闭按钮改成一次事件委托：原来每层都换绑 `root.onclick`，下层被还原后它的 ✕
  会落到上层那个已失效的 handler 上，点不动。
- 新增 `closeAllSheets()`，路由换页时整叠收掉，免得上一页的确认框飘到新页面上。
- 还原下层时关掉入场动画（`.no-anim`），否则会重放一次「从底部升起」，看着像又开了一个。

**回到本条**：「分支与标签管理」里的删除确认、新建分支现在都是叠在上面的层。
删完点确定 → 上层关闭 → 面板原样回来，`paint()` 就地刷新列表；新建成功同理。
不再重开面板，也就没有「先回仓库页再开」的那一下。

验证（无头 Chromium，桩接口，统计请求数）：
- 删 `dev`：面板未消失、列表只剩 `main`、`/repos/x/y` 请求数增量为 **0**（没有退回仓库页重拉）。
- 新建 `feat`：回到面板且新分支已在列表里。
- 分层单测：两层叠加时 DOM 只有一层、关上层后下层回来且按钮可点；`Esc` 只关一层；
  ✕ 关掉最后一层后 `#sheet-root` 收起；换路由后整叠清空；`confirm` 叠在面板上确认后面板仍在。
# GitLite v1.2.62（分支与标签管理：删完/建完不再被弹回仓库页）

> 一条：在「分支与标签管理」里删掉一个分支或标签，面板直接消失、人落回仓库页。
> 版本号 1.2.62 / versionCode 1002062。

**根因**：`UI.sheet` 只有一个槽位（`root.innerHTML` 直接覆盖，没有栈），
删除前的确认弹层一开就把这个面板顶掉了；确认后弹层自己 close，面板自然不在了。
原来删完调 `paint()` 刷的是已经被摘下来的 DOM，等于什么也没发生 —— 看起来就像「删完自动回到仓库页」。

**改法**：删除成功、删除失败、新建成功三条路都改成「重新打开面板并带回去原来的页签」，
人始终停在这块面板里，列表也是刷过的。顺带把新建那条也改了（它原来更直接：成功后 `closeSheet()`，
连确认弹层都不需要也会退回仓库页，同一个毛病）。

验证：无头 Chromium 实测删除 `dev` 后仍是「分支与标签管理」面板、列表只剩 `main`；
新建 `feat` 后面板同样保留、新分支已出现在列表里。
# GitLite v1.2.61（仓库「更多」菜单收口：撤掉分支/标签列表，管理入口进来）

> 两条：仓库页「更多」里那两枚「分支」「标签」按钮去掉；设置页的「分支与标签管理」
> 挪进「更多」，设置页的「分支保护 / 规则集」挪进「仓库分析」面板。
> 版本号 1.2.61 / versionCode 1002061。

**1. 「更多」菜单**：去掉「分支」「标签」两个路由项，换成「分支与标签管理」——
这个面板本来就能新建、删除分支和标签，比先进列表页再找按钮直达。
（`/owner/repo/branches`、`/tags` 两条路由仍然认，外部链接和 GitHub 链接解析不受影响。）

**2. 仓库设置页**：整块「分支与安全」摘掉，两枚按钮各归其位 ——
「分支与标签管理」上移到「更多」，「分支保护 / 规则集」下移到「仓库分析」面板
（它读的是规则本身，属于「看看现状」，跟协作者、归档这类要动手改的设置不是一类）。
设置页顺带删掉两条随之作废的文案键。

验证：无头 Chromium 检查「更多」九项、无分支/标签；设置页 `#x-refs`/`#x-protect` 均不存在；
「仓库分析」五行 `traffic,stats,community,pages,protection`，点 protection 能打开规则面板。
# GitLite v1.2.60（仓库列表补清除按钮，Gist 页去掉多出来的 ×）

> 两条：我的仓库列表的筛选框里没有清除按钮；我的 Gist 页那枚 × 却重复出现。
> 版本号 1.2.60 / versionCode 1002060。

**1. 我的仓库列表：补上清除按钮**
「最近更新 / 最近推送 / 最新创建 / 名称」下面那个筛选框以前只有输入框，要清空只能把字一个个删掉。
现在右侧多一枚 ×，按输入内容显隐，点一下清空并重新拉一次列表（不是只在本地藏行 ——
这个框是发给 GitHub 的 `q`，得重新请求）。「已 Star」列表的筛选框同一套写法，一起补上。

**2. 我的 Gist 页：去掉重复的那枚 ×**
那个框是 `type="search"`，Android WebView 会给它自带一枚原生取消按钮（`::-webkit-search-cancel-button`），
而我们自己又画了一枚 `.clear`，于是有字的时候两枚并排出现，看起来像多出来一个。改法两条：
- 这个框不再用 `type="search"`（筛选纯本地，不需要原生那套行为）；
- 样式里把 `input[type="search"]` 的原生取消按钮全局禁用，以后哪个框再写成 search 也不会重复。

验证：无头 Chromium 实测仓库列表输入 `demo` 后 × 出现在框内右侧、点击清空且列表重拉；
Gist 页输入后只有一枚 ×，位置在框内。
# GitLite v1.2.59（修「编辑我的 Gist 报『这个 Gist 没有文件』」）

> 一条：我的 Gist 列表长按「编辑」总是弹「这个 Gist 没有文件」，任何 Gist 都进不了编辑器。
> 版本号 1.2.59 / versionCode 1002059。

**根因**：`editGistById` 先 `GET /gists/{id}` 补齐正文，然后直接 `.then(editGist)`。
请求层 `API.get` 回的是 `{ data, status, headers }` 这层信封，不是 Gist 本身；
`editGist` 读 `g.files` 自然得到 `undefined`，随即落到「没有文件」的兜底提示。
详情页当初是把 `r.data` 传进去的，所以只有列表长按这条路坏。

**改法**：
- 取信封里的 `.data` 再交给编辑器，并对空响应给一句「返回内容为空」，不再误报成「没有文件」。
- 顺手少一次请求：详情页手上已经有每个文件的正文，`editGistById(id, g)` 命中时直接进编辑器，不再重复拉取。

验证：无头 Chromium 模拟列表项长按 → 菜单 →「编辑」，编辑器拿到 `a.md` 与描述，无任何报错提示。

# GitLite v1.2.58（默认「官方优先」，Gist 搜索框，三处顶栏图标收掉）

> 五项：通道策略默认改成「官方优先」、我的 Gist 加顶部筛选框、
> 我的 / 设置 / 下载管理 / 首页的顶栏按用途各收掉一枚图标。
> 版本号 1.2.58 / versionCode 1002058。

## 改动

**1. 通道策略默认「官方优先」**

- 默认档从 `auto`（镜像优先）改成 `officialFirst`：先直连官方，失败或太慢才走镜像。
  改动在三处并保持一致：`JsBridge.readDlPolicy()` 的兜底、`setDownloadPolicy()` 的非法值回落、
  `DownloadChannels.candidates(url, allowMirror)` 这个不传策略的重载。
- 用户**显式选过**的档位照旧保留（比如以前手动选了「镜像优先」就还是镜像优先）；
  只有从没设过的机器会走到新的默认值。
- 面板文案跟着换位：「官方优先（默认）」「镜像优先」（后者不再标默认）。

**2. 我的 Gist 顶部筛选框**

- 段选（我的 / 已 Star）下方多一个搜索框，**本地筛、不发请求**，输入即生效。
- 匹配范围是这一行的 **描述 + 每个文件名**（行上带 `data-q`，只在渲染时拼一次）。
- 一条都没命中时列表里出现一行「没有匹配的 Gist」；右侧一键清空后自动恢复。
- 列表是异步画的，画完会把当前关键词再筛一遍 —— 切页 / 重载不会让筛选「自动失效」。
- 隐藏用的是行内 `display` 而不是 `hidden` 属性：`.list-row` 自己是 `display:flex`，
  会盖掉 `[hidden]` 的 `display:none`，写 `hidden` 等于没藏。

**3. 顶栏图标按页面收掉**

| 页面 | 之前 | 现在 |
|---|---|---|
| 首页 | 菜单（刷新 / 我的主页 / 设置） | 无菜单，只留翻译与下载管理 |
| 我的 | 菜单（设置） + 翻译 | 都没有（页面里本来就有设置、关于两枚常驻按钮） |
| 设置 | 翻译 | 无翻译 |
| 下载管理 | 翻译 | 无翻译 |

翻译按钮的实现加了一张「不挂」的路径表（`/profile`、`/settings`、`/downloads`），
换页时若已挂上会主动摘掉；菜单则是把 `P.feed` 与 `P.profile` 的 `menu/onMenu` 整段删除。

## 验证（无头 Chromium + 桩）

| 路径 | 顶栏按钮 |
|---|---|
| `/` | 下载管理 + 翻译（无菜单） |
| `/profile` | 仅下载管理 |
| `/settings` | 仅下载管理 |
| `/downloads` | 仅「通道管理」 |
| `/explore`、`/notifications` | 各有自己的菜单 + 下载管理 + 翻译 |

Gist 筛选（三条 Gist：`alpha demo/a.md`、`beta note/b.py`、`gamma/alpha.js`）：

| 关键词 | 命中 |
|---|---|
| `alpha` | 2 条（描述命中 g1、文件名命中 g3） |
| `b.py` | 1 条（g2） |
| `zzzz` | 0 条 + 出现「没有匹配的 Gist」 |
| 点清除 | 恢复 3 条，提示行消失 |

通道策略：`App.channelPolicy()` 返回 `officialFirst`，面板文案「官方优先（默认）」。
包内前端 32 个文件 0 问题；`aapt` 显示 `1002058 / 1.2.58`；
APK 1 223 729 字节，SHA-256 `e3700897…5bc515d`；签名未变，可直接覆盖升级。

# GitLite v1.2.57（修百度翻译后页面文字错位）

> 一个真 bug：百度把**长行按句切开**返回，条目数不等于请求行数，
> 而代码按「第 i 条对应第 i 行」硬取，于是从被切的那一行起全体错位 ——
> 页面上就是「这段的中文跑到了下一段」。版本号 1.2.57 / versionCode 1002057。

## 原因

百度通用翻译接口的 `q` 支持多行（用 `\n` 分隔），但返回的 `trans_result`
**不一定一行一条**：一行太长时它会按句切成好几条，每条 `src` 只是那行的一段。
上一版是这么取的：

```js
var arr = lines.map(function (_, i) { return list[i].dst; });
```

条目一多，第 2 行拿到第 1 行的后半句、第 3 行拿到第 2 行的开头……
整页译文就像洗过牌。

## 改法

**1. 按 `src` 归行，不按序号硬取**

每条结果都带 `src`，把同一行的碎片拼起来，正好等于那一行的原文（忽略空白）：

- 拼到相等 → 这一行收完，换下一行；
- 行都收完还多出来的条目 → 接到最后一行后面；
- 多行怎么拼都拼不齐 → 这一批不再指望批量，**改成一行一请求**（并发 2），
  逐行拼接它自己的碎片。

**2. 碎片之间按标点决定要不要补空格**

它按句切，碎片大多以标点收尾，直接拼；只在上一段停在句中标点、
或两边都是拉丁字母时才补一个空格 —— 中文之间不插空格，
「翻成英文」时也不会出现两个词粘在一起。

**3. 不走上层「对半拆批」那条路**

`translateBatch` 的自动拆批最多三层（20 → 10 → 5 停），5 段那一档一旦对不齐
会**整组失败**、那几段就永远停在英文。所以降级逻辑发生在引擎内部，
按行重发，不再把错位当异常抛出去。

## 验证

用无头 Chromium + 桩模拟了百度的两种真实返回形态（三段英文：

`First paragraph. It has two sentences.` / `Second paragraph has three. This is two. And three.` / `Third one.`）：

| 模拟形态 | 请求次数 | 结果 |
|---|---|---|
| 每行按句切成多条（1+3+2 条） | 1 | 三段各自拿到自己的译文，没有串行 |
| 多行被糊成一条 | 1 + 3（降级逐行） | 三段仍各自正确 |

另用 Node 单测了归行函数：正常、只切第一行、两行都切、完全对不上（抛错）、
单行被切三段、末尾多出条目，六种情况全部符合预期。

包内前端 32 个文件 0 问题；`aapt` 显示 `1002057 / 1.2.57`；
APK 1 222 765 字节，SHA-256 `7acceb10…e2da50ad0`；签名未变，可直接覆盖升级。

# GitLite v1.2.56（Gist 菜单恢复「克隆地址」并加「复制直链」，新增百度翻译引擎）

> 两件事：Gist 的复制项按名字归位（克隆地址复制仓库地址、新增「复制直链」复制文件 raw 地址），
> 翻译引擎多一家国内直连的百度翻译（自填 APP ID + 密钥），顺带修好一个真的会报错的调用。
> 版本号 1.2.56 / versionCode 1002056。

## 改动

**1. Gist 菜单：名字与动作对得上**

- 「复制地址」改回「**克隆地址**」（复制的仍是 `git_pull_url`，`git clone` 能直接用）。
- 新增「**复制直链**」：复制文件本身的 raw 地址，点开就是纯文本。
  单文件直接复制；多文件先弹一层「选一个文件」，不猜用户要哪一个。
  地址优先取接口返回的 `raw_url`，没有就按 GitHub 的固定格式拼
  `https://gist.githubusercontent.com/{owner}/{id}/raw/{file}`。
- 详情页右上角与「我的 Gist」列表长按仍是同一个 `gistMenu`，一次改动两处同时生效。

**2. 新增百度翻译引擎（官方接口，自填 APP ID + 密钥）**

- 走 `https://fanyi-api.baidu.com/api/trans/vip/translate`，签名是
  `md5(appid + q + salt + key)`；WebView 里没有 `crypto.md5`，所以 `translate.js`
  自带一份小的 MD5（只在这一处用，UTF-8 正确，`md5('abc')` 与标准实现一致）。
- 一次请求能带 20 段（`q` 用 `
` 分隔，`trans_result` 按顺序对应，空白段换成空格以免条数错位），
  只在这家自己的批大小上生效，不影响别家。
- 错误码翻成人话：APP ID/密钥不对、频率限制、余额不足、语言方向不支持、服务未开通、超时。
- 「填 Key」按钮按引擎分派：百度分两步问（先 APP ID 再密钥），存完当场用一句话验一次，
  错在哪一步直接说出来。APP ID 与密钥只存本机。
- 池子从两家变三家：MyMemory（默认主力）、DeepL API（填 Key）、百度翻译（填 APP ID + 密钥）；
  默认顺序把百度排在最后，没填就不进池。

**3. 顺手修掉一个会真报错的调用**

`translate.js` 里有五处 `resetNoop()`，而这个名字**在文件里根本没有定义**
（是某个已删除功能留下的尾巴）。清译文缓存、切目标语言、切引擎、保存 DeepL Key 时
都会走到它 —— 抛 `ReferenceError`，后面的 `resetPool()` 与验证提示全被跳过，
表现就是「保存了 Key 但没反应」。这五处已删除（它们想作废的状态本身早已不存在）。

**4. 英文界面里几处露中文的引擎面板文案**

「参与自动协作 / 未配置 / 启用 / 停用 / 填 Key / 已填 Key」等补了英文对照，
百度与 DeepL 的短名也走 i18n，切英文界面不再中英混排。

## 验证

| 项 | 结果 |
|---|---|
| Gist 菜单（已 star 的 g1） | Actions / Edit / Delete / Unstar / **Clone URL** / **Copy raw link** / Open in browser / Share |
| 复制直链 | 复制出 `https://gist.githubusercontent.com/lhj3432/g1/raw/a.md`，提示「Raw link copied」 |
| 引擎面板 | 三家依次为 MyMemory / DeepL API / Baidu Translate，各带「Set key」 |
| 百度签名 | 请求体 `sign` 为 32 位十六进制、`appid` / `to=zh` 正确；两段输入回两条译文且顺序一致 |
| 端到端 | 页面上一段英文经引擎链翻成中文并上屏 |
| 语法 | 全部前端 `node --check` 通过；`md5('abc')` = `900150983cd24fb0d6963f7d28e17f72` |
| 包内前端 | 核对 32 个文件，0 个有问题 |
| 包信息 | `aapt`：`1002056 / 1.2.56`；APK 1 221 341 字节，SHA-256 `f3fd9e89…d89d8ffbf` |

# GitLite v1.2.55（Gist 菜单共用一份、清缓存多一行测速、精选列表下线）

> 四件事：翻译引擎再收一家到两家（设备端与自定义接口整体删除）、
> 我的 Gist 的操作菜单改成「按状态切换 Star / 复制地址」并且列表长按也能出、
> 清除缓存面板里把「通道测速」单列一行、探索页的「精选列表」整块移除。
> 版本号 1.2.55 / versionCode 1002055。

## 改动

**1. 翻译引擎只剩两家官方接口**

- 删掉「设备端翻译」（依赖系统语言包，Android WebView 基本没有 `window.Translator`）
  与「自定义接口」（要用户自己架服务）。
- 现在池子里就两家：MyMemory（免密钥、按天有匿名配额）与 DeepL API（填 Key 才进池）。
  `prompt('引擎：…')`、默认顺序、短名表、`probe()`、`isReady()` 一起同步，
  注释里还在讲这两家的段落也改回了现状，不留「代码里已经没有、注释里还在说」的坑。
- i18n 里 8 条只属于这两家的文案键删掉，新增 3 条英文对照。

**2. 我的 Gist：菜单只有一份实现，Star 跟着状态走**

- 以前详情页右上角菜单把 Star 写死成 `PUT /gists/{id}/star`：已经 Star 过再点还是 Star，
  永远取消不了；「克隆地址」也只是复制了个 git 地址，名字却像要克隆。
- 现在 `gistMenu(g)` 一处实现，详情页右上角与「我的 Gist」列表**长按**共用：
  先查 `/gists/starred`（REST 没有「单个 gist 是否已 star」的字段）再弹菜单，
  所以菜单里是 **Star** 还是 **取消 Star** 一定是真状态；点一下按反方向发
  `PUT` / `DELETE /gists/{id}/star`，成功后作废星标列表缓存。
- 「克隆地址」改名为「**复制地址**」，复制的还是 `git_pull_url`。
- 列表长按里「编辑」先 `GET /gists/{id}` 拉全正文再进编辑器 —— 列表接口给的文件内容不全，
  直接进编辑器会把长文件截断；长按松手带出的合成 click 一并吞掉，不会顺手跳页。

**3. 清除缓存面板：通道测速单独一行**

- 测速本身不落盘（样本只读前 1MB 进内存算吞吐），唯一写磁盘的是上一版为了
  「面板一打开就有数字」存的成绩（`probe_at` / `probe_val`）。
- 现在这条存档不再常驻：**停止测速即删**；清除缓存面板里也单列一行
  「通道测速缓存」，显示真实字节数并带一个「清」，点它只清这一项。
- 内存里的成绩保留 —— 它不占磁盘，而且「自动」选通道要靠它挑当前最快的一条；
  开机后台预热（读那条存档）随之删除，省掉一段永远读不到东西的代码。

**4. 探索页「精选列表」下线**

- 「发现」区只剩「热门仓库」一个入口，`EXPLORE_LISTS` 数据表、列表页与列表内仓库页、
  两条路由（`?tab=lists` / `?tab=list&id=`）一起删掉；旧深链落到发现页根视图，不会白屏。

## 验证

| 项 | 结果 |
|---|---|
| 探索页 | 无「精选列表」，有「热门仓库」，有「筛选」按钮 |
| Gist 菜单（已 star 的 g1） | Actions / Edit / Delete / **取消 Star** / Copy URL / Open in browser / Share |
| 清缓存面板 | 有「通道测速缓存 312 B」与「清」；点「清」后变 `0 B`、按钮消失 |
| 语法 | 全部前端 `node --check` 通过 |
| 包内前端 | 核对 32 个文件，0 个有问题 |
| 包信息 | `aapt`：`1002055 / 1.2.55`；APK 1 216 073 字节，SHA-256 `b32432f0…c8eae325` |

# GitLite v1.2.54（通道策略挪进「通道管理」，就在「下载通道」下面）

> 一处位置调整：三档通道策略从「下载通道」选择面板移到「通道管理」面板，
> 紧跟在「下载通道」那一行下面。版本号 1.2.54 / versionCode 1002054。

## 改动

- 「通道策略」原来在**下载通道选择面板**的最上面（面板一打开先是策略、才是通道清单）。
  现在挪到**通道管理面板**里，位置就在「下载通道」那一行下面 ——
  一个是「这次走哪条」，一个是「按什么规矩排先后」，连在一起才看得懂。
- 选择面板里不再有策略行，只剩提示、重测速、通道清单、新增通道，回到它本来的职责。
- 三档的含义、存哪、怎么读都没变（`dl_policy` → `JsBridge.readDlPolicy/setDownloadPolicy`），
  只是入口换了地方；公共实现收在 `App.CHANNEL_POLICY / channelPolicy / channelPolicyText /
  pickChannelPolicy` 一处，描述行与菜单项共用同一张表，避免两处说法不一。

## 验证

- `node --check` 全部前端脚本通过；无头 Chromium 打开通道管理面板：
  策略行存在、描述渲染为 `Official first · Direct connection first, mirrors only on failure`
  （读的是已存的 `officialFirst`），选择面板里已无策略行。
- 包内前端 32 个文件逐字节 0 问题；`aapt` 显示 `1002054 / 1.2.54`。

# GitLite v1.2.53（翻译报错修复 + 审查清单里的优化项）

> 修掉上一版翻译一按就报的那条错，并把上一轮审查列出的「可以优化的 8 项」
> 与「外部依赖替代方案」逐条落地。版本号 1.2.53 / versionCode 1002053。
> **本版未推送仓库、未建 Release。**

## 修复

- **翻译失败：BATCH_PARALLEL is not defined** —— 上一版删 youdao 引擎时替换了
  `BATCH_PARALLEL` 上方那段注释，漏了收尾的 `*/`，于是 `var BATCH_PARALLEL = 3;`
  被并进注释里，翻译一启动就抛「未定义」。补上闭合，并用脚本全仓扫了一遍
  「未声明常量」「注释块不配对」，其余命中都是字符串/正则里的字面量。

## 优化（原「三、可以优化的 8 项」）

- **头像只取用得到的尺寸**：`Util.avSrc(url, px)` 给 `avatars.githubusercontent.com`
  追加 `s=`（上限 460、下限 32），列表里的 24px 头像不再拉 460px 原图；
  `private-user-images` 带签名参数的一律原样返回。
- **限流提示改成倒计时**：`makeError()` 记下 `x-ratelimit-reset`，错误框渲染成
  「接口频率已达上限，N 秒后可重试。」并由全局 1 秒 tick 自动走秒，到点解锁按钮。
- **图片代理压缩**：`ImageProxy` 对 PNG/JPEG 超过 300KB 的图做 `inSampleSize`
  降采样 + WebP q82 重编码，压不小就放弃；命中缓存的图直接变小，流量与解码都省。
- **缓存命中也做后台再验证**：命中缓存立刻上屏，同时静默发一次 `If-None-Match`，
  304 只续时间戳、200 就把缓存换新。TTL 从此只决定「多快能看见」，不决定「内容多旧」。
  10 秒内刚验证过的不重复问。
- **配额面板多一张 GraphQL 卡**：`rateLimit{limit remaining resetAt cost}`，
  与核心接口分开显示，各自进度条。
- **议题 / PR 会话合并成一次请求**：登录态走 `timelineItems`，评论与事件一起回来
  （`IssueComment.databaseId` 保证改/删评论的 id 仍然可用）；未登录或任何失败
  静默退回原来的 comments + timeline 两个 REST 请求。
- **通知列表保持 REST**：GraphQL 里没有 notifications 字段（已验证：
  `Field 'notifications' doesn't exist on type 'User'`），无可替换。
- **仓库首屏不变**：首屏本来就只有 `GET /repos/{full}` 一个请求（缓存 5 分钟），
  没有可合并的多余往返。

## 外部依赖（原「五、外部依赖替代方案」）

- **下载通道策略可切**：新增三档 —— 镜像优先（默认，国内最快）/ 官方优先 /
  只走官方。以前「镜像在前、直连兜底」是写死的，海外网络白绕一圈也没法关掉。
- **死通道自动剔除**：真实下载失败会记账（连不上、404、返回 HTML 错误页），
  同一条镜像连续 3 次失败就冷却 10 分钟，冷却期内不排进候选链，到点自动复活；
  下载成功一条就把账清掉。直连永不剔除 —— 它是最后的安全网。
- **公告 RSS 6 小时长缓存**：成功存一份、失败退回上一次的（哪怕过期），
  没有缓存就当这一分类为空；断网也不会让整条活动流跟着失败。
- **DoH 只在失败时才用**：系统解析抛异常时补一次 DoH，两个端点都没答案就冷却
  5 分钟，避免每个请求都白等一轮超时。
- **翻译失败给可操作的两句**：缺中英语言包时说清楚去系统设置下载；
  MyMemory 日额度用完时说明 UTC 零点恢复、可改 DeepL/自定义接口。
- **外链统一走应用内浏览器**：`window.openWeb` 收成 api.js 里唯一一份实现，
  原先散在 8 个文件里的 `openExternal ? … : window.open` 二十余处全部改走它；
  只有明说「用系统浏览器打开」的那一处保留跳出去。

## 验证

- `node --check` 全部 48 个前端脚本通过；无未闭合注释、无未声明常量。
- 无头 Chromium 跑 `#/explore`、仓库页、议题页、通知页：无 JS 异常；
  通道面板的「通道策略」行渲染为 `Mirrors first (default) · Fastest in mainland China…`。
- 包内前端逐字节核对：32 个文件 0 个有问题；`aapt` 显示 `1002053 / 1.2.53`。
- 签名未变（证书 SHA-256 `d824a1d4…dd88`），可直接覆盖升级。

# GitLite v1.2.52（能删则删：防护链、四条网页版翻译、517 条死文案）

> 只做减法，不加功能：删掉 2 100 行没人走的代码，翻译引擎里只留官方接口。
> 版本号 1.2.52 / versionCode 1002052。**本版未推送仓库、未建 Release。**

## 改动

- **防护链整块删除**：`Guard.java`（五环校验，`verify()` 早已恒放行）、
  `GuardKeys.java`（证书指纹 / 包名前缀 / 链签名常量）、`BlockedActivity.java`
  （强制下载页——它其实从未在 `AndroidManifest.xml` 里注册，`goBlocked()`
  一调就抛 `ActivityNotFound` 被 `catch` 吞掉），连带 `App.java` 里的
  `sBrokenRing/sBrokenDetail/sBrokenCode`、`check()`、`passed()`、`goBlocked()`
  与 `WebViewActivity` 的那段校验一起删掉；`assets/guard/assets.sha` 也一并清掉。
- **翻译引擎只留官方接口**：删掉四条抓网页的非官方链路 —— Bing（`www.bing.com`
  页面 + `ttranslatev3`）、微软 Edge（`edge.microsoft.com/translate/auth`，早已 404）、
  有道（`aidemo.youdao.com` 演示口，现回 401）、DeepL 网页版（`www2.deepl.com`
  jsonrpc，有客户端版本闸门），以及它们专属的令牌抓取、名额池、合闸退避、
  服务提示识别等约 767 行实现。`DEFAULT_ORDER` 改为
  `ondevice → mymemory → deeplapi → custom`，引擎短名表、探测、引擎管理面板同步收窄；
  `retired`/`isCooling`/`noop 记账`这些只为已删引擎服务的机制也一起清掉。
- **死文案清理**：`i18n-strings.js` 里 517 条在任何脚本中都没有原样引用的键全部删除
  （2 000 行 → 1 486 行，1 976 键 → 1 459 键），其中包括把 `<b>`、`</span>`
  半截标签写进键里的坏条目；删的都是没人引用的，缺键只会回落显示键原文。
- **重复实现合并**：`issue-extras.js` 与 `issue-template.js` 各自那份 `esc()`
  包装删掉，统一走 `U.esc()`。
- **未用的桥方法删除**：`JsBridge.java` 里 9 个前端从未调用的
  `@JavascriptInterface`（`downloadHistoryDiag`/`downloadHistoryNow`/`getClipboard`/
  `getCurrentLogin`/`isAppForeground`/`notifWatchEnabled`/`notifWatchLastCheck`/
  `pruneDownloadHistory`/`setNotifWatch`）全部移除，8 480 行 → 8 350 行。
- **PR「检查」从三次请求变一次**：登录态下改用一次 GraphQL `statusCheckRollup`
  同时取回 CheckRun 与 StatusContext；未登录或 GraphQL 失败时自动退回原来的
  REST 三连，公开仓库不登录也照旧能看。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.52-arm64-v8a.apk`（1 210 585 字节） |
| APK SHA-256 | `079bbbb022b5df7e4d7a34c95718821a0428ec5bed0d6ca5f10555bff0db4b24` |
| 包内源码指纹 SRC_SHA256 | `d9b653b4639de8329b84343791a839da476f21c87b4795fbc59604b044b1a4b6` |
| 版本 / versionCode | 1.2.52 / 1002052 |
| 签名 | 与 1.2.51 相同，可直接覆盖升级 |
| 包内前端 | `verify-apk-web.py`：核对 32 个文件，0 个有问题 |
| 无头巡检 | 登录态渲染 首页 / 探索 / 通知 / 我的 / 仓库页无 JS 报错；引擎表只剩 `ondevice,mymemory,deeplapi,custom` |

# GitLite v1.2.51（同一件事只写一遍）

> 不加功能，只做减法：提示、下载、键值行各自收口到一份实现。
> 版本号 1.2.51 / versionCode 1002051。

## 改动

- **提示统一**：`UI.toast(msg, opts)` 成为唯一出口，支持 `{ms, kind:'ok', dedupe}`；
  `toastOk` 退化为薄封装；翻译层自己那份 3 秒节流状态删除，改用 `dedupe`。
- **下载统一**：新增 `Native.downloadFile(url, name, {headers, category, silent, failText})`，
  收口「原生带头下载 → 退桥方法 → 弹提示」这套逻辑；首页、Markdown 附件、
  发布附件、仓库文件、文件详情、关于页六类入口全部改用它。
- **修掉重复提示**：`Native.download` 内部不再弹「下载失败：…」，失败原因由入口统一带出。
- **修掉无声下载**：文件详情的「下载原始文件」以前点完没有任何提示，现在走统一入口。
- **键值行统一**：新增 `U.kv(k, v)`，走 `.set-row.static.kv` 的省略规则；关于面板
  从字符串相加改成一段 `U.h` 模板。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.51-arm64-v8a.apk`（1 246 138 字节） |
| APK SHA-256 | `b240442171475f59652b832bd707549bd3e1fb6dcc60e9c486f1e6ad2c7d6019` |
| 包内源码指纹 SRC_SHA256 | `f76ee6772dd1ac93d9ed91c91dc6290e48afc912a7b4ca17f3a565c1bea1189c` |
| 版本 / versionCode | 1.2.51 / 1002051 |
| 签名 | 与 1.2.50 相同，可直接覆盖升级 |

# GitLite v1.2.50（提示文案、更新四态提示、未登录也有关于）

> 三件事：翻译与下载的提示文案改成一句说完；版本检测的四个状态都用全局 toast 交代
> （关掉面板也弹）；未登录的「我的」页补上「关于」。版本号 1.2.50 / versionCode 1002050。

## 改动

- **翻译提示**：「已翻译 N 段 · 1.2 秒 · DeepL」等碎片拼接改成整句模板；「已改用」

  →「已切换到」、超长的「所有引擎都不可用…」→「引擎都不可用，暂时显示原文；长按图标可换引擎」等。
- **下载提示**：5 处「开始下载 」+ 文件名改成 `开始下载 {name}`；「下载未能发起」→「无法开始下载」；
  「这条记录太老了，重试不了」→「这条记录没有下载地址，无法重试」。
- **版本检测四态提示**：正在检测更新… / 发现新版本 {ver} / 已是最新版 {ver} / 检测更新失败，请稍后再试；
  走全局 toast，离开关于面板仍然可见。
- **未登录的「我的」页**：除登录卡与清除缓存外，始终显示「设置」与「关于」（带版本号）。
- 英文包补 26 条对应文案。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.50-arm64-v8a.apk`（1 244 634 字节） |
| APK SHA-256 | `b3e765c9037a6b2534219e7095a0af6bc0cb3fb4f1ef486f727421f63856215b` |
| 包内源码指纹 SRC_SHA256 | `9623597672cb2674e904e8574e95749a80f8642227d8d9c6fce01b245de98825` |
| 版本 / versionCode | 1.2.50 / 1002050 |
| 签名 | 与 1.2.49 相同，可直接覆盖升级 |

# GitLite v1.2.49（关于页只在有新版时说话）

> 三件事：关于页默认不显示最新版本信息；右上角下载图标的角标和轮询删掉；
> 版本检测带令牌、只走官方 API，不再落代理通道。版本号 1.2.49 / versionCode 1002049。

## 改动

- **关于页**：打开时不再出现「正在检测…」「已是最新版」这类占位与废话行；
  只有检出比本地新的版本时才显示「最新版本 vX + 下载最新版」；
  检测失败则只显一行「检测更新失败，点此重试」。
- **右上角下载入口**：去掉角标与它的自适应轮询（有任务 2 秒 / 无任务 15 秒），
  连带清掉 `dlBtn`、`refreshDownloadBadge()` 和 `.dl-badge` 样式；
  未读通知角标不受影响。
- **版本检测**：已登录自动带令牌（5000 次/小时，避免匿名 60 次撞限流）；
  请求层新增 `opts.official`，直连失败后不再轮换加速通道 —— 通道可能回缓存旧数据，
  会误报「有新版本」。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.49-arm64-v8a.apk`（1 243 230 字节） |
| APK SHA-256 | `1690bd9793ad76700a9fe579ee9803729188d515438619237dcab6178adf32a4` |
| 包内源码指纹 SRC_SHA256 | `0445756f5d81569712d8157ba741910fd6a2868329d7850c66dacd54bb2d0ab6` |
| 版本 / versionCode | 1.2.49 / 1002049 |
| 签名 | 与 1.2.48 相同，可直接覆盖升级 |

# GitLite v1.2.48（版本检测官方优先，通道 3 秒判败）

> 本版两件事：关于页的版本检测改成「官方 API 优先」，加速通道每条最多等 3 秒。
> 版本号 1.2.48 / versionCode 1002048。

## 改动

- **版本检测三级取数**：① 直连 `api.github.com`（8 秒上限，成功即用、不碰通道）；
  ② 官方不通才轮换加速通道（每条 3 秒）；③ 全不通显示「检测失败 + 点此重试」，
  不猜版本。通道可能回缓存旧数据，所以不让它排在官方前面。
- **请求层新增 `opts.cap`**：给单次直连一个自定义上限，不传仍是 30 秒。
- **通道超时 12 秒 → 3 秒**（`CHANNEL_TIMEOUT`）：只作用于走通道的请求；直连仍 30 秒；
  测速不受影响。十条通道全挂时，从「转两分钟」变成「十几秒内给结论」。
- `version.lock` 里那条「重跑 tools/gen-guard.py」的说明改成现状（防护链已关闭）。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.48-arm64-v8a.apk`（1 243 710 字节） |
| APK SHA-256 | `2ac721ca2955bbf5284d209d76c7568857f7761ce157a38e22ebd3df95a61540` |
| 包内源码指纹 SRC_SHA256 | `0488421ebd5359d679c2d06771d27b02fe67a3e43045063caca454675c266ecd` |
| 版本 / versionCode | 1.2.48 / 1002048 |
| 签名 | 与 1.2.47 相同，可直接覆盖升级 |

# GitLite v1.2.47（一轮代码体检的收尾：模板化、整句翻译、死代码）

> 本版把上一轮体检里能做的都做了：版本号来源收敛、缓存加上限、批量取最新发布、
> 死代码清理、模板与整句翻译迁移，并修掉下载页两处「把 HTML 标签写进翻译键」的
> 真 bug。版本号 1.2.47 / versionCode 1002047。

## 改动

- **版本号只剩两处**：`version.lock` 与 `app/build.gradle`；`api.js`、`GuardKeys`、
  `JsBridge`、`MainActivity` 全部改从 `BuildConfig` / 原生 `appVersion()` 取。
- **缓存加上限**：`api.js` 内存缓存 `CACHE_MAX = 120`，按最久未用淘汰。
- **轮询自适应**：未读角标隐藏时跳过；下载角标有活跃任务 2 秒、无任务 15 秒、后台跳过。
- **最新发布批量取**：Star / 仓库列表改一次 GraphQL 问 40 个仓库的 `latestRelease`，
  失败才退回逐仓库 REST。
- **死代码**：前端删 6 个无调用函数；`JsBridge.java` 删 8 个方法（8680 → 8480 行），
  删前删后各 grep 一遍、编译通过。
- **模板与翻译**：新增 `Util.h` / `I18n.tf`，仓库页、首页、详情页、附件上传、关于面板、
  下载页逐页迁移；12 处中文碎片改整句，英文包补齐。
- **下载页**：整页迁模板，文案全部走 `t()`；修掉翻译键里带 `</span>` / `</div>` 的 bug；
  计数括号改半角；「不再提示」改写设置项 `dl_advice_off`，重启后仍生效。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.47-arm64-v8a.apk`（1 243 182 字节） |
| APK SHA-256 | `4184b3ba72f60d8954f60dfa831ee1f9d221656fe163bc5dfc370bb52c6d84bc` |
| 包内源码指纹 SRC_SHA256 | `1b8f02eb4ac69bc9a05dd6a69e5661d9a39e900a425a5fa1b49767b591d3a51a` |
| 版本 / versionCode | 1.2.47 / 1002047 |
| 签名 | 与 1.2.46 相同，可直接覆盖升级 |

# GitLite v1.2.46（关于面板去掉包名）

> 本版更新：「关于」面板删掉包名一行，只剩应用名 / 版本号 / 最新版本检测 / 仓库地址。
> 版本号 1.2.46 / versionCode 1002046。

## 改动

- 移除「包名 com.githublite.app」这一行；
- 上游注释同步改掉（原来写着「只有应用名、版本号、包名」）；
- 版本检测逻辑未动：线上与本地一致写「已是最新版」，不一致给可复制的下载链接。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.46-arm64-v8a.apk`（1 241 062 字节） |
| APK SHA-256 | `fd36ab51e139b1c6ff8f9bff36b0a536a27c4bd9a8511cbb46f071613a923ce0` |
| 包内源码指纹 SRC_SHA256 | `9e0df11f9dd88e4cc680389c583499507203a1e0713dd0afa3861c167fbabc9c` |
| 版本 / versionCode | 1.2.46 / 1002046 |
| 签名 | 与 1.2.45 相同，可直接覆盖升级 |

# GitLite v1.2.45（关于页自动检测新版本 · 一键在应用内下载）

> 本版更新：打开「关于」面板即去问一次仓库最新发布标签，与本地版本号比对；
> 不一致时给出该版本 APK 的下载地址（可复制），点一下在应用内直接下载；
> 一致时只写「已是最新版」。版本号 1.2.45 / versionCode 1002045。

## 病根

「关于」页只有本地版本号，线上有没有新包得自己进仓库翻 Release 再肉眼比对 tag。

## 改法

- 打开面板请求一次 `GET /repos/lhj3432/Gitlite/releases/latest`（匿名读，不带令牌）；
- **一致** → 一行「已是最新版」，不给可点项；
- **不一致** → 显示线上版本号 + APK 下载地址；点整行用原生 DownloadManager 在应用内下载
  （`GitLite-<ver>-arm64-v8a.apk`，不传 category，落到设置的下载目录）；
  行尾复制图标或长按整行复制链接；资产优先取 `arm64-v8a` 的 `.apk`，
  没有就退到任意 `.apk`，再没有就退成「打开发布页」；
- **失败** → 「检测失败」+「点此重试」，不静默留空；
- 本地比线上新时补一句「本地版本高于该发布版」。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.45-arm64-v8a.apk`（1 241 042 字节） |
| APK SHA-256 | `c826d9008f9f3926c9890a255caaa44f92b22478fd19c7bc6e37f03ac55df3df` |
| 包内源码指纹 SRC_SHA256 | `2617867e23536c2c9245d6c31c28ed2d3a486a0d57012b34158cd5ef8d7e3592` |
| 版本 / versionCode | 1.2.45 / 1002045 |
| 签名 | 与 1.2.44 相同，可直接覆盖升级 |

# GitLite v1.2.44（加载失败自动重试 · 再轮流换通道 · 全试完才停手）

> 本版更新：页面加载报错（超时、「响应内容读取失败」这类）先自动重试一次，
> 仍失败就按「通道管理」里的通道轮流换通道重试，直到通了；全部试过仍失败才停手并复位。
> 版本号 1.2.44 / versionCode 1002044。

## 病根

`withRetry()` 只对 GET 的 502/503/504 与「请求超时」重试，而「响应内容读取失败」
是在 `.then()` 里抛的，早出了它的范围 —— 见一次就整页报错。通道管理里配的一串通道
此前只服务附件下载，页面数据一条都不用。

## 改法

- 「传输 + 解析 + 空体判定」合成一次完整尝试 `attempt(url, viaChannel)`；
- **原地再试一次**（同直连、500ms 后），网络抖一下不惊动用户；
- 仍失败 → **按通道表轮流换通道**（`前缀 + 原始地址`，`?url=` 形式自动编码），
  从上次成功那条之后开始轮，不会每次都从第一条试；
- 全试完仍失败 → **停手并复位**（光标回 0，即直连），抛出最初那条错误，文案不变；
  期间提示一次「网络不稳，正在切换通道重试…」；
- 边界：只对 GET；只对网络类错误（status 0 / 空体 / 5xx / 408 / 429）；
  走通道时剥掉 `Authorization`（不给第三方代理令牌）；每条通道最多等 12 秒。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.44-arm64-v8a.apk`（1 238 914 字节） |
| APK SHA-256 | `bb3326eb9a4ed4bfc3a7445737e8e5dc0266686a2829a7f2cdb0e78bf08462da` |
| 包内源码指纹 SRC_SHA256 | `9ba37979a0927723a384df76409c020e0a3d6bb0e747f599dc3a69ffac684b65` |
| 版本 / versionCode | 1.2.44 / 1002044 |
| 签名 | 与 1.2.43 相同，可直接覆盖升级 |

# GitLite v1.2.43（勾选设置不再被清缓存误伤 · 面板可选清除）

> 本版更新：首页挑的仓库、探索页活动的分类勾选被当作设置项，清除缓存默认保留；
> 清除缓存面板新增「同时清除勾选设置」开关，默认不勾。版本号 1.2.43 / versionCode 1002043。

## 病根

这两项选择和缓存存在同一套 key-value 里，清除缓存的白名单里没有它们 ——
清一次缓存，首页退回「还空着」，活动分类也被重置。它们不是能重新拉回来的数据，
是用户的选择。

## 改法

- `App.SETTING_KEYS = ['home_picks','explore_cats']`，`clearAllData()` 默认把两项并进
  前端 localStorage 白名单、也一并发给原生 `prunePrefs`；
- 面板加开关「同时清除勾选设置」（副标题写明是哪两项），默认不勾；勾上才
  `clearAllData({picks:true})`，清完写回空值（首页空态、活动默认全选）；
- 提示文案跟着分叉：默认「登录状态与设置已保留」，勾了则「…勾选设置也已重置」。

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.43-arm64-v8a.apk`（1 236 762 字节） |
| APK SHA-256 | `2c6c1ba522d8f80c187bd50339adafeb686fca3aa57e2bed90f9f8c04161fd51` |
| 包内源码指纹 SRC_SHA256 | `66c612acdc079c221354306307a49dce9226dba4ca51f010074eb551dda8ddad` |
| 版本 / versionCode | 1.2.43 / 1002043 |
| 签名 | 与 1.2.42 相同，可直接覆盖升级 |

# GitLite v1.2.42（热门仓库按钮不再退回探索页 · 列表统一流式上屏）

> 本版更新：探索页「热门仓库」里点「今日/本周/本月」或语言 chip 不会再退回探索页；
> 通知、我的议题、仓库列表、精选列表、首页议题等列表改为「来一页画一页」的流式加载。
> 版本号 1.2.42 / versionCode 1002042。

## 热门仓库：按钮不再走路由

以前点上方的分段或语言 chip 会整页退回探索页 —— 跳转只写了 `?range=&lang=`，少了
`tab=trending`，而探索页是按 `tab` 分派的，于是被当成根视图重画。补参数只是第一层；
第二层是这交互还依赖一次完整路由往返，任何一环丢了参数，结果都一样。

现在彻底不依赖路由：控件只改数据参数，直接就地重画这一块容器；地址栏用
`history.replaceState` 静默同步（失败也不影响界面）；`P.explore` 另加兜底 ——
没有 `tab` 但带 `range`/`lang` 进来，一律按热门仓库渲染。

## 列表统一流式

`API.paged()` 新增逐页回调 `onPage(累积条目, 是否最后一页)`，来一页画一页。
顺手修掉一个真 bug：它以前只认「响应是数组」，遇到搜索接口的 `{total_count, items}`
会把整个包装对象当成一条结果 —— 界面上就是一行 `//issues/undefined`。

| 页面 | 以前 | 现在 |
| --- | --- | --- |
| 通知 | 一次 50 条，等齐才画 | 50 × 4 页，逐页接上 |
| 我的议题 / PR | 一次 50 条 | 50 × 2 页 |
| 仓库列表 | 一次 100 条（超出看不到） | 100 × 5 页，逐页 |
| 探索-精选列表 | 一次 30 条 | 30 × 3 页 |
| 首页议题 / 概览 | 和资料卡 `Promise.all` 一起等 | 资料卡先出，议题随后补 |

## 校验

| 项 | 值 |
| --- | --- |
| 文件 | `GitLite-1.2.42-arm64-v8a.apk`（1 235 622 字节） |
| APK SHA-256 | `c40ba729f1fadf2da7303d2aac14a5d31bbe551bd16a8b77e4b2a8a19c88856a` |
| 包内源码指纹 SRC_SHA256 | `299f1d156bf3d70cb629a2a91ba0e35901bffbe0d2ad46b2a8285ad8e6d06bc9` |
| 版本 / versionCode | 1.2.42 / 1002042 |
| 签名 | 与 1.2.41 相同，可直接覆盖升级 |

# GitLite v1.2.41（去掉「译文缓存」按钮 · 活动流字号对齐仓库列表）

> 本版更新：清除缓存面板不再单独给译文缓存开一个按钮，整清仍包含译文；
> 探索页活动流的字号抬到与「我的仓库」列表一致。版本号 1.2.41 / versionCode 1002041。

## 「译文缓存」那一行删了

上一版把它单列成一行按钮（「已存 N 条 · 体积」，点一下只清译文）。现在这行整块移除：
清缓存回到一个整体动作，面板说明里的「译文缓存」仍列在会被清除的内容里，
`App.clearAllData()` 里清译文的调用原样保留。

`clearTrCache()` 之前修的两个问题继续有效（清空时未取消 400ms 延迟落盘、计数与脏标记未归零）——
它们也服务于翻译菜单的「清空译文缓存」和「关掉自动翻译即清缓存」。

## 活动流字号跟仓库列表对齐

| 位置 | 现在 | 对齐 |
| --- | --- | --- |
| 活动首行（含单行条目） | 14px | 仓库名 `.row-title` |
| 第二行简介 / 摘要 | 13px | 仓库简介 `.row-desc` |
| 时间戳 | 12px | 仓库卡片 meta |

以前整段是 13px，比仓库列表小一号，两个页面来回看会觉得字在缩。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.41-arm64-v8a.apk`，1 231 482 字节 |
| APK SHA-256 | `8a2b66bea617bbf0a0a40a93e52eaaaf1039faf61022cd38d6be9a5ef924fe66` |
| SRC_SHA256 | `6debef5c9b1626e34a8efc1a6bab5d7299fa05b45dd6fc07dd383c61108ed708` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.40（去掉「仅发布」档 · 活动流流式上屏并统一 30 天 · 清缓存单列译文缓存）

> 本版更新：关注菜单只剩三档真状态；活动流分批上屏、全部分类只显示最近 30 天；
> 「清除缓存」把译文缓存单独列出来，可以只清它。版本号 1.2.40 / versionCode 1002040。

## 「仅发布」是假状态，删了

GitHub 的订阅接口只有「订阅 / 忽略」，没有「只收发布」。那一档是本机偏好 + 通知页前端过滤凑的：
仓库仍按全部活动订阅，邮件和推送照旧，界面却声称只收发布，还得在列表顶上解释「隐藏了几条」。
现在菜单是四项：参与和 @提及 / 全部活动 / 忽略 / 自定义…，订阅就是全部活动，通知页不再做前端过滤。

## 活动流：流式 + 统一 30 天

- **流式**：我的仓库每扫完一批、Star 仓库每查出一个版本就立刻上屏，不再等所有源到齐；
  每条目带唯一 key 去重，分批交也不会重复。
- **30 天**：时间窗口从 45 天收到 30 天，并且每一类都过这把尺子 —— 公告 RSS 以前不筛，
  几个月前的条目会混进「活动」里当新闻看。
- 读取中那句「正在读取其余分类…」加 20 秒兜底，卡住的源不会让它永远挂着。

## 清除缓存：译文缓存单列

译文缓存存在本地设置里，原生统计看不到它，清完回来看「设置与记录」还那么大就以为没清干净。
现在面板多一行「译文缓存（已存 N 条 · 体积）」，点它只清译文；顺手修掉清空时那 400ms 延迟落盘
会把空表写回去的 bug，计数与脏标记一起归零。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.40-arm64-v8a.apk`，1 232 094 字节 |
| APK SHA-256 | `eb028d7c3f7c33745cc4ed02887ef5a243ce68966937d0349a55264b8951eb1c` |
| SRC_SHA256 | `7f38839b4939d523553e9bad7699cb6f9c46f0f3da1dab749ae23922b9872ff3` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.39（探索页子页返回按层级退回探索页）

> 本版更新：从「探索 → 发现 → 热门仓库 / 精选列表」返回，先回探索页，而不是被甩回首页；
> 这些子页顶栏也终于有了返回箭头。版本号 1.2.39 / versionCode 1002039。

## 为什么以前会跳回首页

判断「是不是标签根页」时先把 `?tab=` 裁掉，于是 `/explore?tab=trending` 被当成 `/explore` 本身：
横向切换 → `replaceState`，历史里没留这一层，深度还是 0；按返回时没有层级可退，
就落到「不在首页就回首页」的兜底，直接跳到首页。

## 改了什么

- `/explore?tab=…` 认作探索页**往里一层**：走 push、深度 +1，返回自然退回 `/explore`。
- 判据只认 `tab=` 这一种子视图。带别的查询串的标签页（搜索的 `?q=`）保持原样 ——
  否则每次改关键词都压一条历史，返回键会把搜索步骤倒着走一遍。
- 子页顶栏显示返回箭头（以前 `P.explore` 整页带 `tab`，箭头被一起吞了）。
- 兜底再退一步：先回「这一页所属的标签」，没有归属才回首页，外部链接直接进子页也不会跳首页。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.39-arm64-v8a.apk`，1 230 894 字节 |
| APK SHA-256 | `ad0acfcbf20596e037e3544696b98c24a479c99bc128727aea2777d75e8a2840` |
| SRC_SHA256 | `a80bb7ae897ecc3135ce1b995a13324f5f222b0ff06172171154e2b86ba1fa66` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.38（活动流按勾选加载，勾什么取什么）

> 本版更新：探索页「活动」不再一进页面就把六类全拉一遍，改成只加载当前勾选的分类；
> 勾选一变立刻重载缺的那部分。版本号 1.2.38 / versionCode 1002038。

## 以前勾不勾都在请求

筛选只是「画的时候丢掉」，请求照发：一个只看发行版的人，进页面照样等公告 RSS、
我的仓库翻页、建议搜索。现在数据源各自声明「我能喂哪几类」，只取当前勾选里还缺的。

## 拆成五个源

- **公告**：GitHub Changelog RSS；
- **关注动态**：一个请求同时喂星标 / 仓库 / 关注 / 发行版；
- **我的仓库**：我名下仓库上的 star 与新 fork（喂星标 / 仓库）；
- **Star 仓库发版**：按 `published_at` 过滤窗口，同仓库只留最新一条；
- **建议**：按 Star 列表里最常见的语言挑高星未 Star 项目。

判断按**源**算：一个源取过一次，它负责的几类都算有数据，勾上兄弟分类不会再发一次同样的请求。

## 勾选变动即刻生效

勾上新分类 → 只补拉缺的源，先画出已有内容，底部提示「正在读取其余分类…」，到齐补画；
取消勾选 → 立刻重画、**不发任何请求**（已取到的条目留在池子里，再勾回来是瞬时的）。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.38-arm64-v8a.apk`，1 230 022 字节 |
| APK SHA-256 | `c08c8d25834efeb3511017b99453b4987728fdeae664df850a7014a9e4585e7f` |
| SRC_SHA256 | `c14e0976a2c08723fe4fcafd255567c7c6550d881df83033a939f1000c842f0e` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.37（翻译对象跟上首页与探索页的新内容）

> 本版更新：首页的议题标题、探索页发行版的仓库简介、活动流里的议题/评论摘要都能被翻译；
> 首页与活动流补上「画完就打招呼」的刷新点，不再等那 260ms 兜底。
> 版本号 1.2.37 / versionCode 1002037。

## 三类漏网的内容

翻译原来只认 `.md` / `.repo-desc` / `.profile-bio` / `.repo-blurb` 四种容器。首页和探索页重写后：

- 首页「待处理议题」的标题不在其中；
- 探索页「发行版」第二行（上一版刚改成仓库简介）只是个 `muted`；
- 活动流里议题 / 评论的摘要同样没有标记。

现在新开一个 `.tr-body`（语义是「行式列表里用户写的正文」，不复用 `repo-blurb` 免得语义串味），
挂到这几处标题与摘要上，发行版第二行再加 `repo-blurb`。

## 画完就说一声

首页和活动流都是原地 innerHTML 重建，不走 Router，翻译拿不到 pushState / hashchange，
只能靠 MutationObserver 的 260ms 兜底 —— 体感是「进首页半秒后简介才变中文」。现在渲染末尾直接
`touchTran(host)`，缓存里的中文立刻回填，新段马上进流程。

## 仍然不翻的东西

仓库名、`repo #7 · 3 天前`、星数、语言、探索页入口标题与副标题、分类名、精选列表名 ——
这些是界面文案，翻了只会更难认。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.37-arm64-v8a.apk`，1 229 014 字节 |
| APK SHA-256 | `70ab1a6bbdf921cf08c0d48c74068bda538eb60828f563469f978519d6fcf176` |
| SRC_SHA256 | `6406306ba28a170f78d73128e05b22f13cf0ad3f7c977a225005239d2572ae8d` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.36（发行版：仓库名进仓库，标签进版本，第二行显示仓库简介）

> 本版更新：活动流「发行版」一行里两个链接各管一件事，第二行小字换成仓库简介。
> 版本号 1.2.36 / versionCode 1002036。

## 两个链接各管一件事

上一版为了「点哪都进得去」把仓库名和版本标签都指向了发布页，结果这一行没有一条路能进仓库本身。
现在：**仓库名 → 仓库页**，**版本标签 → 这个版本**。想确认「这是谁家的仓库」还是「这版写了什么」，
看手指落在哪半边。

## 第二行改成仓库简介

原来是 release 的 name（版本标题），跟仓库做什么无关；遇到 `name == tag` 的 release 干脆没有第二行，
行高忽高忽低。现在显示仓库简介（截 110 字）；简介为空时退回 release 的 name，都没有才不渲染这一行。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.36-arm64-v8a.apk`，1 228 278 字节 |
| APK SHA-256 | `30a7c97a09c5490fae9786059b8b23d7f5f6cc2a5f5ed85920aa474faa900e2c` |
| SRC_SHA256 | `3e104e59d11a02386a7d9cba923a12a298d3798078ae0a74e92a95f13a10770d` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.35（发行版的版本标签可点，同一仓库只留最新一条发布）

> 本版更新：活动流「发行版」里版本号变成可点链接；一个仓库只显示最新的一条发布。
> 版本号 1.2.35 / versionCode 1002035。

## 版本标签可点

以前这一行只有仓库名是链接，版本号 `v1.2.35` 只是加粗文字 —— 手指落在版本号上点不动。
现在标签也包成链接，和仓库名指向同一处（该版本的发布页）。

## 同一仓库只留最新一条

一个仓库连发几个版，时间线会连着冒好几条；同一条动态还可能从两条路各来一次
（我 Star 的仓库的 release + 关注的人触发的 ReleaseEvent）。现在两层收口：

- 每个仓库只挑窗口内 `published_at` 最大的那条渲染；
- 合并时按仓库名去重，时间倒序下保留第一条（即最新），把两处来源撞车的情况也挡掉。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.35-arm64-v8a.apk`，1 228 162 字节 |
| APK SHA-256 | `1e6657a05cc80905032315908babfac9cd9fd3bb7eb6b1b00ed1612aa466832b` |
| SRC_SHA256 | `304dd2c09a364d7ce7b8376ff67a614a35e53b6a1242069c2c2394d05805a33b` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.34（活动流扫我名下全部仓库，发行版只列「最近真发过」的版本）

> 本版更新：活动流里「谁 star / fork 了我的仓库」从只看 4 个仓库改成扫全部仓库；
> 「发行版」改成按 `published_at` 过滤，并覆盖我 Star 的全部仓库。
> 版本号 1.2.34 / versionCode 1002034。

## 我的仓库：全部扫描，而不是最活跃的 4 个

上一版为了控请求数只看「最近有推送的 4 个仓库」，仓库多的人只看得见最活跃那几个。
现在先按 `updated` 倒序把我的仓库翻完（最多 300 个），再筛出 45 天内动过的去查：

- 被 star / fork 过的仓库，GitHub 会把 `updated_at` 刷成当时，所以**全量扫描不等于全量请求**；
- 星标只在 `stargazers_count > 0` 时才查，且直接翻到最后一页 —— 这个接口固定升序，最新的人在末尾；
- `forks_count > 0` 才查 forks（`sort=newest`）；批量 4 个一组串行推进。

## 发行版：不是「每个仓库的最新 release」，是「最近发布的版本」

`releases?per_page=1` 取的是 created 倒序第一条，可能是两年前的版本，却和刚发的并排显示。
现在 Star 列表按 `updated` 倒序翻页（最多 200 个），用 `pushed_at` 落在 45 天内的仓库当候选
（发版=推 tag，`pushed_at` 必变），每个查 `releases?per_page=5` 并**按 `published_at` 逐条过滤**，
每条显示「仓库名 + 版本标签」，单仓库最多 2 条。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.34-arm64-v8a.apk`，1 227 706 字节 |
| APK SHA-256 | `904094724a5a60a4cb7c3b8413c5f137cb2244b7eb9bf6a7cec4b538c44df97f` |
| SRC_SHA256 | `90fbca54e296bc025e900f6e3cc577d87a8505bc44b0f27b31a7a3d067bef206` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.33（待处理议题两处口径统一、分类收进筛选菜单、活动补「我的仓库上的 star / fork」）

> 本版更新：首页「待处理议题」与「我的议题 → 待处理」改成同一份查询；探索页的活动分类
> 收进右上角「筛选」菜单；活动流的「星标」「仓库」补上别人 star / fork 我的仓库。
> 版本号 1.2.33 / versionCode 1002033。

## 两处「待处理」对齐

首页原来只查「指派给我的」，而「我的议题」查的是 `involves:@me`（指派 + 我提的 + @我 + 我评论过的），
同一天能看到 2 条和 5 条两个答案。现在首页直接用后者那份查询、取前 8 条，点「全部」过去数字和条目一致。

## 分类不再占一屏

六枚分类 chips 常驻把时间线挤掉半屏，而旁边那枚「筛选」按钮其实没绑事件、点了没反应。
现在 chips 收进筛选面板：点「筛选」弹六行勾选，改一项立即生效，按钮上带 `5/6` 这样的计数；
全关时保底留一类，不会白屏。

## 活动流能看见「谁 star / fork 了我的仓库」

`received_events` 只推「我关注的人做了什么」，别人对我的仓库动手从来不会出现在里面。
这两类现在各自补一份：星标请求 `stargazers` 时带 `application/vnd.github.star+json`
（只有这个媒体类型才返回 `starred_at`），复刻取 `forks?sort=newest` 的 `created_at`；
只看自己名下最近活跃的 4 个仓库、只留 45 天内的动作、剔掉自己，读作
「alice star 了你的仓库 lhj3432/x」。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.33-arm64-v8a.apk`，1 226 090 字节 |
| APK SHA-256 | `85daa9f69eb2d4cb5b9ec5917afbf8da643d7d39caea1ee64791a4997c6ef172` |
| SRC_SHA256 | `113103bd580d48abe23fe746baaa8b445b8beaf15f19fd3b74a297293a5e3064` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.32（首页只留「我挑的仓库 + 待处理议题」，探索页对齐官方 App）

> 本版更新：首页去掉上一版加的概览内容，改成「指定仓库列表（从已 Star 里挑）+ 待处理议题」；
> 探索页重做为「发现（热门仓库 / 精选列表）+ 活动（六类可筛选）」。
> 版本号 1.2.32 / versionCode 1002032。

## 首页：我自己挑的仓库，和等我处理的议题

上一版首页是「最近更新的仓库 + 近期动态」——那是个人主页概览的复制品，想看动静点个人主页就够了。
首页现在只回答两件事：

- **我的仓库**：从 Star 列表里勾选常看的几个，存的是仓库快照，点开即见、不用再发请求；
  右侧「选择」随时改，「全部」跳到我的仓库列表；一个都没挑时给一张卡：「从 Star 列表挑选」。
- **待处理议题**：`/issues?filter=assigned&state=open`，最多 8 条，带 `repo #编号`、多久前、评论数；
  空态说明「指派给你、还没关闭的议题会出现在这里」。

## 探索页：发现 + 活动

- **发现**：`热门仓库`（今日 / 本周 / 本月 star 涨得最快的，可按语言再筛）、`精选列表`
  （有趣的仓库、学习资源、命令行神器、自托管、前端框架与库、AI 与模型）。
- **活动**：一条可筛选的时间线，六类分类 —— **公告**（GitHub Changelog）、**发行版**
  （关注的人 + 我 Star 的仓库新发的版）、**星标**、**仓库**（新建/fork/转公开）、**关注**、**建议**
  （按我 Star 仓库的主要语言挑的、我还没 Star 的项目）。PushEvent 这类纯代码推送不进时间线。
- 分类开关会记住；全关时保底留一类，不会白屏。公告标题点击直接开系统浏览器。

## 校验

| 项目 | 值 |
| --- | --- |
| APK | `GitLite-1.2.32-arm64-v8a.apk`，1 224 278 字节 |
| APK SHA-256 | `5c3fd1503fe3dda9c5d2f34f5ce71ae41b70835e035e7419a77e285c28d81fea` |
| SRC_SHA256 | `092d6484588407924c01df607d747c106fd258f63df6f4232743472a38a2add1` |
| 签名 | 与上一版相同，可直接覆盖升级 |

# GitLite v1.2.31（首页 = 个人主页概览）

> 本版更新：首页的「我的仓库」全量列表换成概览内容 —— 最近更新的 6 个仓库 + 近期动态。
> 版本号 1.2.31 / versionCode 1002031。

## 首页不该是「仓库页的副本」

原来首页登录后就是一串「我的仓库」（最多 100 条），跟点「我的仓库 → 全部」看到的是同一份东西，
只是短一点：首页最该回答的两件事 —— **哪几个仓库刚有动静**、**我最近做了什么** —— 反而都没有。
现在首页正文与个人主页「概览」一致：

- **最近更新的仓库**：6 条，按 `repoActivity`（`max(pushed_at, updated_at)`）降序，
  所以刚发过版、刚 Star、刚推过代码的都能排上来；
- **近期动态**：自己账号的最近活动（推送 / 发版 / Star / 议题 / PR…），最多 8 条。

数据来源：`/user/repos?sort=updated&per_page=12`（本地重排后截 6 条）、`/user/events?per_page=15`；
`/user/events` 失败时自动退回 `/users/{login}/events/public`，至少不会整块空掉。

「全部」与「新建」仍在标题行右侧：完整列表走「我的仓库 → 全部」，新建走原来的对话框。
上面的头像卡与快捷入口（我的仓库 / 我的 Star / 议题 / PR…）保持不变。

## 验证

无头 Chromium 跑解包后的真实前端（API 打桩，8 个仓库 + 3 条动态）：

- 两个小标题：`最近更新的仓库 新建全部`、`近期动态`；
- 仓库只列 6 条且是最新的 6 个：r8、r7、r6、r5、r4、r3；
- 动态三条都渲染出来（「推送了 1 个提交到 … 的 main」「发布了 v1.0」「star 了 …」），
  提交摘要、时间都正常；
- 请求参数正确：`/user/repos {"sort":"updated","per_page":12}`、`/user/events {"per_page":15}`；
- 包内 `assets/web` 32 个文件与源码逐字节一致，`window.__ERR` 为空。

# GitLite v1.2.30（「全部收藏」两档互补）

> 本版更新：「全部收藏」熄灭时看的是「已 Star 但还没归类」的仓库，这组为空时自动点亮。
> 版本号 1.2.30 / versionCode 1002030。

## 一枚按钮，两档不重叠

上一版的开关是「全部 Star ↔ 全部收藏」，两档有一大半重叠：同一个仓库在两档里都出现，
看的人分不清自己在看哪一份。这一版把它掰成互补的两半：

- **亮** = 收进任意收藏夹的那些（「全部收藏」，点列表名可再收窄）；
- **灭** = 已 Star、但一个收藏夹都没进的那些（待归类的）。

## 待归类为空时自动点亮

如果每个 Star 过的仓库都已经进过收藏夹，熄灭状态下就是一屏空白——没有任何可看的。
这时进页面会自动点亮一次，直接给出「全部收藏」。只自动切一次：用户自己把开关关掉
是他明确的选择，硬掰回去按钮看着就像失灵。

空状态文案也跟着改了：熄灭时不再是「还没有 Star 的仓库」，而是「没有未分类的仓库 /
Star 过的都已收进收藏夹；点亮「全部收藏」可看全部」——原来那句话在这一档里是错的。

## 验证

无头 Chromium 跑解包后的真实前端（API 打桩，两个 Star 的仓库）：

- 两个都未归类：熄灭状态，列表两行都在（r1、r2），开关不亮；
- 两个都进了列表：进页面立刻点亮 `全部收藏*`，列出 r1、r2，chips 显示；
- 手动关掉：不亮、0 行，空态文案「没有未分类的仓库 / Star 过的都已收进收藏夹；点亮「全部收藏」可看全部」，
  没有被自动掰回点亮；
- 包内 `assets/web` 32 个文件与源码逐字节一致，`window.__ERR` 为空。

# GitLite v1.2.29（取消最后一个勾 = 取消 Star）

> 本版更新：收藏夹面板把勾全取消时自动取消 Star；我的 Star 页去掉「全部」，只留一枚「全部收藏」开关。
> 版本号 1.2.29 / versionCode 1002029。

## 勾全取消 = 不要这个仓库了

上一版把「收藏夹」收敛成 Star 列表之后，还剩一个缝：在「加入收藏夹」面板里把勾一个个取消，
仓库会从所有列表里出去，但星还亮着 —— 界面显示已 Star，收藏夹里却找不到它，
用户只能再回仓库页点一次星。现在取消最后一个勾会直接取消 Star，面板同时关掉：

- 面板里勾掉的不是最后一个 → 只提示「已移出收藏夹」，星不动；
- 勾掉的是最后一个 → `DELETE /user/starred/{full}`，提示「已取消 Star，并从收藏夹移除」，
  面板关闭、星星图标与文字一起回到 `Star`；
- 解开收藏动作抽成 `RepoStar.unstar()`，仓库页的星按钮和这里走同一段代码，不会再各写一份；
- 顺手修了「取消 Star 后按钮还亮着实心星」：`paintFlags()` 以前只改文字，没换图标。

## 我的 Star：一枚按钮，两种范围

顶部原来那对「全部 / 收藏夹」，左边那个就等于本页默认状态，白占一格。现在只剩一枚
**「全部收藏」**开关：

- 灭着 = 全部 Star 过的（默认）；
- 亮着 = 只看收进收藏夹的那些，下面出现各列表 chips，点列表名可再收窄；
- 再点一下灭掉，回到全部 Star。

## 验证

无头 Chromium 跑解包后的真实前端（API 打桩，仓库在 l1、l2 两个列表）：

- 勾 l1、l2 → 两个列表计数都变 1；
- 取消 l2（还留在 l1）→ 只有「已移出收藏夹」，**没有** `DELETE` 请求；
- 取消 l1（最后一个）→ `DELETE /user/starred/lhj3432/Gitlite`、面板关闭、按钮文字回 `Star`、
  两个列表计数归零、提示「已取消 Star，并从收藏夹移除」；
- 我的 Star 页 `#fseg` 只有一个按钮「全部收藏」，点一次点亮并显示 chips，再点熄灭；
- 成品包内 `assets/web` 32 个文件与源码逐字节一致，`window.__ERR` 为空。

# GitLite v1.2.28（Star 即收藏）

> 本版更新：仓库页点 Star 自动弹出收藏夹面板；取消 Star 同时从所有列表摘掉；收藏夹不再有独立的「全部收藏」名单。
> 版本号 1.2.28 / versionCode 1002028。

## 收藏夹只有一份事实：Star

以前应用里有两套「喜欢」：一套是 GitHub 的 Star，一套是本机的收藏名单（`fav_stars_*`）。
结果同一个仓库能同时「已 Star 未收藏」「未 Star 已收藏」，列表页还要多画一个收藏按钮，
点哪个都不算全对。这一版把收藏名单删掉，**收藏夹就是 Star 列表本身**。

- 仓库页点 `Star`：先 `PUT /user/starred/{full}`，成功后**自动弹出「加入收藏夹」面板**，
  勾选要放进哪些列表，也可以现场新建；
- 仓库页点 `已 Star`：`DELETE /user/starred/{full}`，同时把这个仓库**从所有收藏夹列表里摘掉**，
  提示「已取消 Star，并从收藏夹移除」（404 也按取消成功处理，不留假状态）；
- 「更多」菜单里「加入列表」改名为**「加入收藏夹」**；
- 收藏夹页去掉「全部收藏」按钮，条目不再显示「收藏 / 已收藏」，收藏状态只由列表成员关系决定。

## 顺带修掉的一个假按钮

同步开着时，列表是官网 Gist 的镜像。镜像里没有某个列表 id（同步从没成功、或列表刚在本机建），
以前的「加入 / 移出」会直接返回失败 —— 面板上明明列着这个列表，点勾却没反应。
现在镜像里找不到就回退处理本机那份，并且推官网失败会把镜像回滚、给出提示，不再假装成功。

## 验证

无头 Chromium 跑解包后的真实前端（API 打桩）：

- 点 Star -> `PUT /user/starred/lhj3432/Gitlite`，按钮变 `已 Star`，面板自动弹出（选项「我的列表 / 新建列表」）；
- 再点 -> `DELETE`，按钮回 `Star`，`listsAfter` 里该仓库已从列表移除，提示「已取消 Star，并从收藏夹移除」；
- 收藏夹页：chips 只有列表名 + 「新建」+「已同步」，无「全部收藏」；条目无收藏按钮；空态文案已改；
- 成品包内 `assets/web` 32 个文件与源码逐字节一致（新增 `tools/verify-apk-web.py` 做这道检查）。

# GitLite v1.2.27（关注菜单新增「仅发布」）

> 本版更新：Watch 菜单在「全部活动」下面多一档「仅发布」；版本号 1.2.27 / versionCode 1002027。

## 只想要发版通知的仓库

有些仓库只关心「什么时候发新版本」，但 GitHub 只有「全部活动」和「忽略」两个极端，
中间的「只收发布」在公开接口里并不存在 —— `PUT /repos/{o}/{r}/subscription` 只认
`subscribed` / `ignored`，多塞一个 `reasons` 数组会被静默丢掉（实测回 200，
`reason` 依旧是 `null`），网页版的 Custom 走的是带 CSRF 表单的私有端点，令牌用不了。

所以这一档落在应用内：

- 服务端仍然订阅「全部活动」—— 不订阅，发布通知根本不会来；
- 本机记一条偏好（`notif_rel`，与设置项分开存）；
- 通知页把该仓库除 `Release` 以外的主体挡掉，并在列表顶上写一行
  「已按「仅发布」隐藏 N 条其它通知」，不少消息也不瞒着你；
- 菜单里打勾、按钮文案变「仅发布」、图标换成 tag；
- 切回「全部活动」「参与和 @ 提及」「忽略」时偏好自动清掉。

诚实的边界：GitHub 的邮件与手机推送仍按全部活动发，过滤只发生在本应用的通知页。

## 验证

无头 Chromium + 解包后的真实前端（API 打桩，含 4 条通知：本仓库 Release / Issue / PR + 别的仓库 Issue）：

- 菜单五项：参与和 @提及、全部活动、**仅发布**、忽略、自定义…，当前档打勾；
- 选「仅发布」-> `PUT {subscribed:true, ignored:false}`，按钮变 `仅发布`，`notif_rel` 落盘；
- 进通知页：只剩「Release」+「别的仓库的 Issue」两条，顶上提示「隐藏 2 条其它通知」；
- 回仓库页：勾在「仅发布」上；切「全部活动」-> 偏好清空，通知页恢复 4 条、提示消失；
- `window.__ERR` 为空。

---

# GitLite v1.2.26（仓库关注按钮：四档通知菜单）

> 本版更新：仓库页「关注」按钮从「关注 / 取消关注」两点切换，改成对齐网页版的四档通知菜单；版本号 1.2.26 / versionCode 1002026。

## 关注按钮现在是一个状态选择器

网页上那枚按钮不是开关，是四选一：

| 菜单项 | 实际请求 | 效果 |
|---|---|---|
| 参与和 @ 提及（默认） | `DELETE /repos/{o}/{r}/subscription` | 只收你参与、被 @ 或被指派的通知 |
| 全部活动 | `PUT {subscribed:true, ignored:false}` | 议题、PR、发布、讨论每次都通知 |
| 忽略 | `PUT {subscribed:false, ignored:true}` | 完全不通知，也从关注列表里消失 |
| 自定义 | 打开网页版 `/{o}/{r}/subscription` | 逐项勾选事件类型（REST 无此能力） |

点开后当前状态打勾，点同一项不会重复发请求。按钮文案跟着变：`关注` / `已关注` / `已忽略`，
「忽略」时图标换成闭眼。

## 为什么「忽略」必须单独做

以前只有一个 toggle，`不想收通知但也不想彻底静音` 这种需求在 App 里没有出口 ——
而 GitHub 的默认档（参与与 @ 提及）恰恰就是它。现在三档各自可点。

## 顺带修的两处

- 切换后紧跟一次 `clearCache`，30 秒的订阅缓存不会让按钮回到旧状态；
- 订阅者数只统计「全部活动」的人，关注 ↔ 忽略切换时头部那行数字同步重画，
  不再出现「按钮变了、数字还是 7」。

## 验证

无头 Chromium + 解包后的真实前端（API 打桩，记录每个请求）：

- 默认档（服务端 404 无订阅记录）：菜单第一项打勾，点它 -> **0 个写请求**；
- 点「忽略」-> `PUT {subscribed:false,ignored:true}`，按钮变 `已忽略`，关注数 7 -> 6；
- 点「全部活动」-> `PUT {subscribed:true,ignored:false}`，按钮变 `已关注`，关注数 7 -> 8；
- 点「参与和 @ 提及」-> `DELETE /subscription`，按钮回到 `关注`；
- 四行菜单 60~77px 高、无横向溢出，中文文案（`关注通知` / `参与和 @提及` / `全部活动` / `忽略`）不换行压字；
- `window.__ERR` 为空。

---

# GitLite v1.2.25（fork 来源行、关于页仓库链接站内打开）

> 本版更新：fork 仓库在仓库名下方显示「forked from 上游」并可点进上游；「关于」页的仓库地址改为应用内打开；版本号 1.2.25 / versionCode 1002025。

## fork 的仓库：仓库名下方多一行来源

`GET /repos` 在 fork 上会带 `parent`（直接从谁 fork）和 `source`（这条 fork 链最初那个仓库）。
以前这两个字段只用来给「同步上游」状态条做判断，界面上看不到「这个仓库是从哪来的」。

现在 fork 仓库在仓库名下面多一行小字：

```
⑂ forked from  lhj3432/Gitlite
```

- 链接走站内路由（`#/owner/name`），点了直接进上游仓库，不弹浏览器；
- 只取 `parent`，没有就退回 `source`；两者都可能等于自己（改名/转移后的老 fork），排掉；
- 非 fork 仓库完全不渲染这一行，不多占一像素；
- 颜色用强调色、字号比描述更小 —— 它是身份说明，不抢描述的注意力。

## 「关于」页的仓库地址改为应用内打开

上一版在「关于」页加了仓库地址 `lhj3432/Gitlite`，点开是系统浏览器。
既然它就是本应用的仓库，没必要把人踹出去再回来：现在点了先收面板、再走站内路由，
直接进仓库页；长按仍然是复制链接。

## 验证

无头 Chromium + 解包后的真实前端：

- fork 仓库：`.repo-forkline` 文本 `forked from lhj3432/Gitlite`，`href="#/lhj3432/Gitlite"`，链接色为强调色；
- 非 fork 仓库：该行不渲染；
- 关于页点仓库地址：`location.hash` 变为 `#/lhj3432/Gitlite`、面板已关闭、
  `NativeBridge.openExternal` 调用次数为 **0**，仓库页正常渲染；`window.__ERR` 为空。

---

# GitLite v1.2.24（仓库设置里的 Topics 保存后仍是空）

> 本版更新：修掉「Topics 填好、提示已保存，回到页面还是空」；版本号 1.2.24 / versionCode 1002024，签名证书未变，可直接覆盖升级。

## 病根：topics 被塞进了 PATCH，而 GitHub 会静默丢弃它

仓库设置页保存时，把 `topics` 一起放进了 `PATCH /repos/{owner}/{repo}` 的 body。
官方文档在「Update a repository」里写着：

> **Note**: To edit a repository's topics, use the **Replace all repository topics** endpoint.

也就是说 PATCH 根本不认 `topics` 这个字段，**不报错、直接丢掉**。于是名称、简介、网站都改成功了，
接口返回 200，App 提示「已保存」，可服务端 topics 一个都没变 —— 刷新回来自然是空的。

GitHub 的 topics 只有两个专用端点：`GET /repos/{owner}/{repo}/topics` 与
`PUT /repos/{owner}/{repo}/topics`，后者 body 是 `{"names": [...]}`，传空数组表示清空。

## 改法：拆成两步，各走各的端点

1. `PATCH /repos/{full}` 只提交 `name / description / homepage`；
2. 成功后用 `PUT /repos/{full}/topics` 提交 `{names: [...]}`，拿返回值 `data.names`
   回写本地 `repo.topics`，清掉 `repo_<full>` 页面缓存，再 `Router.reload()` ——
   回到代码页时「关于」卡上的 topics 立刻是新的。

顺带处理的边界：

- **重命名**时第二步要用**新**的 `full_name`（旧的已经 404）；
- topics 与原来一样就**不发**第二次请求（也避免覆盖别处的并发改动）；
- Topics 失败（403/404 无权限、422 不合法）不再冒充成功：提示改成
  「名称与简介已保存，Topics 未保存：原因」；
- 加「最多 20 个」的前置校验（官方上限），词条同步进英文包；
- 输入仍允许大写与空格，提交前统一 `trim().toLowerCase()`。

## 验证

无头 Chromium 跑解包后的真实前端，桩掉 PATCH / PUT 记录调用。输入 `android, Root ,kernel` 点保存，实际发出：

```
PATCH /repos/lhj3432/Gitlite        {"name":"Gitlite","description":"demo","homepage":null}
PUT   /repos/lhj3432/Gitlite/topics {"names":["android","root","kernel"]}
```

topics 已不在 PATCH 里，且按小写提交；提示 `Saved`，`window.__ERR` 为空。

---

# GitLite v1.2.23（仓库顶栏四枚等分、仓库分析搬进「更多」）

> 本版更新：顶栏不再横向滑动，四枚等分整行；仓库分析从设置页搬到「更多」；版本号 1.2.23 / versionCode 1002023。

## 顶栏不再横滑，四枚等分

去掉议题、拉取请求后只剩 `代码 / Actions / 发布 / 更多`，390dp 一屏摆得下，横向滑动这层机制整个撤掉：

- `.tabs` 的通用规则保持可滚动（用户页最多八枚、PR 详情页四枚，仍需要它兜窄屏）；
- `#rtabs` 单独覆盖：`flex: 1 1 0` 四枚各占 1/4、`min-width: 0` + 文字省略号、
  `overflow: hidden` 连「意外能滑」都不留。

右侧不再留空，也不需要渲染后「把当前 tab 滚进视野」那一套补丁（代码保留，无可滚距离时天然空转）。

实测（无头 Chromium，`#app` 强制放行后）：四枚按钮宽度 `[125, 125, 125, 125]`，
`scrollWidth - clientWidth = 0`，最后一枚右边缘与容器右边缘相差 `0px`。

## 设置页摘掉「仓库分析」

仓库设置页原来八块里有一块是分析（流量分析 / 仓库统计 / 社区健康度 / Pages），
把「看看数据」混进了「改设置」，整块摘除，设置页只留真正会被改动的项。

「更多」菜单新增 **仓库分析**，打开一个四项面板（沿用 `repo-tools.js` 里现成的
`RepoTools.traffic / stats / community / pages`，不复制实现）；点了先收面板再开下一层，
避免两层 sheet 叠着、返回键先关上层像「点了没反应」。

同一菜单里移除「复制克隆地址」（克隆地址在代码页分支条与仓库主页都能复制，留着重复）。

实测：设置页正文不再出现「仓库分析」「流量分析」；点仓库分析后面板四项齐全（`data-x` 计数 4）。

---

# GitLite v1.2.22（顶栏去掉议题与拉取请求、关于页加仓库地址）

> 本版更新：仓库页顶栏六枚变四枚；「关于」页新增仓库地址；版本号 1.2.22 / versionCode 1002022。

## 顶栏只留四枚

原来六枚（代码 / 议题 / 拉取请求 / Actions / 发布 / 更多），390dp 宽的手机上得横滑才够得着最右边。
现在去掉「议题」「拉取请求」：

- 顶栏：`代码 / Actions / 发布 / 更多`；
- 「更多」菜单新增「议题」「拉取请求」（仓库级列表照样进得去）；
- 「我的」页的「我的议题 / 我的拉取请求」原样保留。

只为那两枚角标服务的取数逻辑一并删掉：以前每进一次仓库页要多打一趟 GraphQL
（议题数 / 未关闭 PR 数 / PR 总数），现在这套请求不再发出。「PR 列表空但仓库其实有」的提示保留，
改成自己探一次总数并按当前档位推出待处理 / 已完成。

## 关于页加仓库地址

`关于 GitLite` 仍只留应用名、版本号、包名，底下一行新增**仓库地址** `lhj3432/Gitlite`，
点一下用系统浏览器打开，长按复制。没有放开源协议、反馈群、赞赏码、指纹表那一套。

---

# GitLite v1.2.21（Sync fork 状态条自动消失 · 统一发放底座包）

> 本版更新：
> - 同步上游状态条只在确实落后上游时出现；已是最新或刚同步成功会自动消失。
> - 版本号 1.2.21 / versionCode 1002021，软件名 GitLite；官方签名证书未变，可直接覆盖升级。
> - 三库统一发放 Buwrt/GitLite-release 构建的同一枚底座 APK；Buwrt/2 本版发放包不含 AI 引擎。
>
> 以下为 v1.2.20 及更早版本的发布说明，保留备查。

---

## GitLite v1.2.20（代码字号全局生效、自动识别平板）

---

# GitLite v1.2.19（双击就地编辑、点编辑进完整表单与单文件下载修复）

> 本版更新：
> - **双击代码区 = 就地改字**：代码还是那一屏代码，只是变成可输入，光标落在双击的那一行、键盘直接弹出，不跳任何表单；工具条临时多出「取消 / 提交更改」，取消零请求恢复，保存后原地重画代码。
> - **点「编辑」才进完整界面**：改分支、填提交信息等「其他信息」都在这里，两条路各管一件事。
> - **修掉「下载失败：failed to connect to localhost/127.0.0.1」**：本机 hosts / VPN 把 `raw.githubusercontent.com` 解析到 127.0.0.1 时，单文件下载自动切换加速通道，失败提示也改成人话。
>
> 以下为 v1.2.18 及更早版本的发布说明，保留备查。

---

以前「收藏夹」里的隔层只存在**本机**：官网 `?tab=stars` 里建的 Lists
在 App 里看不到，换台手机登录同一个账号，列表也全没了。

这一版把收藏夹接上了官网的 **Lists**，两边打通：

- **双向同步**：官网建的列表这里直接可见；这里新建、改名、加删仓库也同步回官网
- **自动同步**：切进收藏夹自动拉一次，从别的 App 切回来再拉一次
- **换设备不丢**：列表跟着账号走，登录同一个号就有
- **权限不够自动退回本机**：令牌缺 `user` 权限时不强推，列表照常用，只是不同步
- **写操作有回滚**：推官网失败会把本地改回去，不会出现「界面显示成功、官网其实没改」

**访问策略不再能靠断网绕过**：上一版只在「联网且拿得到身份」时才判定 —— 登录时断网、退出登录再断网、只把名单地址屏蔽掉，三条都能直接进去。

现在三条路都判：拿不到身份时退回用本机记住的 ID；名单拉不到时用本地缓存；连缓存都没有则按「拦」处理。判定方向从「拿不到就放行」改成「拿不到就拦」，并配一份本地缓存兜底，避免名单源一挂就误伤全体用户。

**长按发布版本可转正 / 转预览**：在「发布」列表里长按任意一条，菜单里多了「转为正式版」和「标记为预览版」，两个方向都能改。

以前只能回网页去点。这在手机上尤其要紧：本 App 的更新检测**跳过预览版**，一个预览版不转正，用户在这个 App 里永远收不到它的更新提示。只改 `prerelease` 一个字段，标题和正文不会被冲掉。

**退出登录真的会记住令牌了**：以前退出时提示「令牌已保留」，实际却把保存的那份一起清了 —— 下次打开登录页，输入框是空的，还得重新去 GitHub 复制一遍。

原因是「当前生效的令牌」和「记住的令牌」共用了同一个存储位，退出必须清前者，于是后者跟着没了。现在分成两份：退出只结束登录态，记住的那份留在加密存储里，下次一键登回来；想彻底清除用登录页的「忘记此令牌」。

顺带改了三件事：

- 登录失败或令牌失效（401）时不再记住 —— 记住一个登不进去的令牌没有意义。
- 提示不再是「无条件说已保留」。写完会立刻读回验证，真记住了才说已保留；
  没记住就明说，免得下次打开才发现令牌没了。
- 退出时先把内存里那份令牌抓下来再去动状态。以前先改状态后读存储，
  唯一能依靠的是 Keystore 解密，它任何一步出岔子就返回空串，令牌当场蒸发。

**仓库设置里能管互动了**：「仓库 → 设置」新增两块。

- **互动限制**（仓库级）：可以限定「只有协作者」「只有贡献者」「已有用户」才能在这个仓库开议题和评论，可设 1 天到 6 个月。走的是官网 Settings → Moderation 同一套接口，已实测可设可查可解除。
- **屏蔽用户**（账号级）：输入用户名即可屏蔽。屏蔽后对方无法 fork / star / watch 你的仓库，也不能开议题、发 PR、评论或 @ 你，原有的 star 会被移除。

⚠️ 屏蔽是**账号级**动作，影响你名下所有仓库，不只是当前这个 —— 界面里已写明。另外这个接口要求令牌带「Block another user」权限，那是细粒度令牌（github_pat_ 开头）才有的；经典令牌（ghp_ 开头）多半调不动，届时会自动提示并给出网页端路径。

**点头像进主页**：议题 / PR 会话里的头像（发帖人、每条评论、PR 评审人、提交与发布详情页头部）现在都能点了，点一下进对方主页。

以前这些头像就是一张孤零零的图，四周没有任何链接 —— 想看这人是谁，只能自己去找用户名再点。列表页的头像本来就能跳（整行带跳转），只有会话流里这批漏了。

**个人主页显示账号 ID**：`@Buwrt` 下方多一行数字 ID，点一下复制。

用户名可以改，改完旧链接就断了；数字 ID 从注册那刻起定死，改昵称、改头像、改用户名都不变。要确认"这到底是不是同一个人"，看 ID 才准。

顺带修掉两个真问题：

- **隔层「计数有、点进去空」** —— 计数走官网镜像、内容走本机，两份数据打架。
  现在读、写统一走同一份。
- **同步一直报 `Selections can't be made directly on unions`** ——
  Lists 的条目是联合类型，查询里少了 `... on Repository` 片段。

体积略有增加（多了一个同步模块），架构没变。

> 这是**预发布版本**，功能还在验证中，遇到问题欢迎反馈。

## 安装信息

| 项 | 值 |
| --- | --- |
| 大小 | 1,276,420 字节 |
| SHA-256 | `c0505234805784bc0bb4d945133c3656f5f491cde44f4e952a349d5bb5d1c4fd` |

<!-- FP-TABLE-START -->
<!-- FP-TABLE-END -->

---

# GitLite v1.2.16（Actions 日志：App 内直接看）

## 这一版做了什么：Actions 日志

以前在 Actions 里点「查看日志」，其实是**被丢去了浏览器** ——
App 里那个按钮是个假动作。

原因不复杂：`/actions/runs/{id}/logs` 不是直接吐日志，
而是 302 跳到一段**带签名的下载地址**。前端既过不去跨域，
又不能在跳转后把令牌摘掉（带着令牌反而会被判成多余凭据，直接 403）。
两件事凑一起，就只有原生层能同时满足：**带着令牌去要，跳走之后摘掉令牌再取**。

这一版把这条路打通了：原生层把日志包取回、解压成文本交给前端，
前端按官网的样子呈现出来。

- **按步骤分栏**：日志包里一个文件就是一个步骤，顶部横滑切换
- **还原 ANSI 颜色**：红是报错、黄是警告、绿是通过，跟你在网页上看到的一样
- **关键字过滤**：输入即筛，命中的行标黄，并告诉你命中了几行
- **一键复制**：整段日志复制走，方便贴给人看
- **取不到时说人话**：日志只在 GitHub 上保留一段时间，
  过期或被清理时会明确提示，并给「在浏览器查看」兜底，不会把人困在空面板里

每个作业单独有一个「查看日志」（只看这一个作业），
右上角菜单里另有「查看完整日志」（整次运行），与官网两个入口对齐。

## 安装信息

| 项 | 值 |
| --- | --- |
| 大小 | 1,295,257 字节（约 1265 KB） |
| SHA-256 | `66574f3378a6f0b58d1a2d09e88b0b7e175deed4c8da0a752e925916a488a1b0` |

<!-- FP-TABLE-START -->
<!-- FP-TABLE-END -->

---

---


---



# GitLite v1.2.15（错误日志 · 两步验证恢复密钥）

## 这一版做了什么：恢复密钥

两步验证（TOTP）页补上了完整的**恢复密钥**功能——
换手机、丢设备时，靠这串码才救得回账号。

**长按账户条目 550 毫秒**即可唤出：

- **还没导入过** → 弹出文件选择器，导入 GitHub 给的
  `github-recovery-codes.txt`，整批收进本地
- **已经导入过** → 随机闪出一条恢复码并自动复制，10 秒后自动收起
- 点某一条可**精确复制单条**
- 重新导入会**整批替换**旧码
- 编辑账户时已导入的恢复码**不会丢失**
- 全程静默，不弹多余提示

## 这一版还带了：错误日志

以前出了问题，只能靠口头描述「它就是打不开」「翻译不动了」——
这一版起，App 会把碰到的毛病自动记成一本**大白话流水账**，
普通用户看得懂，发给帮你排查的人也够用。

长这样：

```
[09:14]  · 开始翻译本页（38 段）
[09:14]  【出错了】翻译：所有引擎都不可用
[09:30]  【闪退了】空指针异常
```

三种前缀：`·` 关键操作、`【出错了】` 功能不好使、`【闪退了】` 程序崩溃。

- **自动记**：翻译引擎全部不可用、页面脚本报错、闪退，都会自己进本子
- **只记今天**：按天分文件，明天自动从空白开始；老文件留 7 天备查
- **在哪**：`Download/GitLite/错误日志/`，文件管理器直接能找到
- **怎么取**：关于 GitLite → 下载错误日志 → 自己选**分享**或**保存到本地**

## 顺手修的

- 上一版错误日志写不进公共目录：路径参数少了 `Download/` 前缀，
  Android 10+ 直接拒绝，还静默失败——现在真落在上面说的位置了
- 移除 GuardDiag 诊断模块（功能已被错误日志覆盖）

## 安装信息

| | |
| --- | --- |
| 版本 | 1.2.15（versionCode 1002015） |
| 大小 | 1,028,563 字节（约 1004 KB） |
| SHA-256 | `f275b1f9df55554857d85f34474111a85bdbdc25d10abd0f62b38c7f2ff24a03` |

# GitLite v1.2.14（翻译速度还原 · 两步验证器：手机上直接出 6 位动态码）

## 上一版做错了什么

v1.2.13 说「免费引擎从 2 家扩到 5 家」，把 DeepL / Google / 设备端
直接放进了协作池。实测这条路错得离谱：

**手动指定「只用有道」翻同一页 —— v1.2.11 是 624ms，v1.2.13 是 9633ms，慢了 15 倍。**

有道本身一点没变慢，是它的活被连不上的引擎抢走了：有道只分到 1 批，
DeepL 被派了 6 次、Google 4 次、设备端 2 次，页面在等那些根本连不上的请求。

当初设想的三重措施全没兜住：

| 措施 | 为什么没用 |
| --- | --- |
| 3 秒闸门 | 把单次从 8 秒砍到 3 秒，但它们被派了十几次，接力下来整页照样 9.6 秒 |
| 权重垫后 | 只相对于有道一家垫后，转轮里「所有慢引擎加起来」占了三分之二的位子 |
| 连续失败摘牌 | 要连续失败 3 次才摘，前 3 批的学费已经交完了 |

**闸门治的是「单次等多久」，治不了「反复派给死引擎」。**

## 这一版改成了什么

**先验证，再准入 —— 能不能用，探一次说了算。**

- 探不过 → 压根不进池。国内用户永远走有道 + MyMemory 那条快车道
- 探过了 → 才准进池。此时它是真能干活的，不是来占位置的

探测在后台跑，不占首屏时间；结果记下来，30 分钟内不再重探
（换 WiFi / 开代理 / 出国之后会自动重探一次）。

| 场景（翻同一页 120 段） | v1.2.11 | v1.2.13 | **v1.2.14** |
| --- | --- | --- | --- |
| 手动指定「有道」 | 624ms | 9633ms | **624ms** |
| 手动指定「MyMemory」 | 612ms | 9621ms | **614ms** |
| 自动（多引擎协作） | 608ms | 9612ms | **607ms** |

## 同一版里还有：看代码 / 改代码变成编辑器的样子（PR #12，来自 @mymine）

1. **长行不用左右拖了** —— 代码默认自动折行，顶上可以切回「不换行」
2. **换行时行号不错位** —— 原来行号是单独一列，代码一折行就对不上；改成按行渲染后，
   行号钉在每个逻辑行的开头
3. **编辑文件时也有行号和语法高亮了** —— 原来是个光秃秃的输入框

## 「免费引擎变多」没有落空

它变成了「**能用的才算多**」：海外能通的环境、或者你挂了代理，
那几家探测一过就自动加入，和 1.2.11 里的有道 / MyMemory 一样是真在干活的引擎。
而国内用户不会再为这个「多」付 15 倍的代价。

顺带一提：首屏竞速（v1.2.13 的另一项改动）经查是**无辜的** ——
纯竞速版实测 624ms，和 v1.2.11 一模一样。这一版没动它。

## MyMemory 配额用完之后，不再每页都白撞一次

它的免费配额是**按天**算的，一天之内不会自己恢复。以前撞上配额只有
「连续失败 3 次就摘牌」管着，而那本账每次换页就清零重来 ——
于是配额早就用完时，**每翻一页都要先白撞 3 批**（每批几十条请求）
才又一次得出「它今天不行」。看到的就是每页都莫名慢一截。

现在记一笔账：确认耗尽后 6 小时内不让它自动进池，连那 3 批学费都省了。
取 6 小时而不是一整天，是因为它的配额按 UTC 日重置 ——
半天给一次机会，跨过零点自动回来。

顺带补了一个漏：配额打满时它也可能直接回 **429**（而不是把警告塞进译文里），
以前只认警告那一种，429 那一路会落回「每页白撞 3 批」的老路。

**手动点名要用它时不受影响** —— 你在菜单里点了它，那就得上。

## 同一版里还有：议题里的图片，加载得跟 README 一样快

同一个 App，README 里的图划到就出来，议题（issue / PR）里贴的截图却要等一下。

根子不在网络，在**预热名单漏了它们**。README 的图渲染时会被丢给原生后台下载到磁盘，
划到时是读磁盘、零网络；议题里贴的图是 GitHub 附件链接，URL 不带扩展名，
于是既被当成 `<video>` 渲染、也进不了只认扩展名的预热名单 —— 每次都要现拉。

现在：GitHub 附件链接也进预热名单（最多 3 个、单张超过 4MB 的不预，
免得为一张大图把后台占满）；探测用的 `<video>` 降级成 `<img>` 时
直接复用已经下载好的那一份，不再重新下一遍。

**一处刻意没改**：拦截仍然只接管带 `image/*` 的请求，`<video>` 一律放行 ——
视频靠 Range 请求做 seek，被整包 200 接过来会把播放弄坏。

## 同一版里还有：议题里的图，改成按官网的答案渲染（不再靠猜）

上面那一项治的是「进不了预热名单」，这一项治的是更靠前的根子：**App 得猜它是什么**。

官网不用猜 —— 它的正文是服务端渲染的。你拖一个文件进议题，GitHub 上传时就记下了
它是什么，渲染正文时直接写出来：

| 你贴的 | 官网渲染出来的 |
| --- | --- |
| 截图 | `<img width="327" height="706" src="…">` |
| 录屏 | `<video src="…">` |

类型和宽高都写在 HTML 里，浏览器一点都不用猜。

我们以前拿的是 Markdown 源码自己渲染，附件在里面是
`github.com/user-attachments/assets/<uuid>` —— **没有扩展名**，看不出是截图还是录屏。
只能乐观当 `<video>` 渲染、拉不动再降级成 `<img>`。代价是：绝大多数其实是截图的
附件都要先白跑一趟视频请求；而且拿不到宽高，图一加载完页面就跳一下。

现在正文改要官方渲染好的那份（接口带 `Accept: …full+json`，一份请求里 Markdown
和 HTML 都有 —— Markdown 留给「引用 / 编辑」，HTML 用来渲染）。

**地址就照官网的样子用**：官方正文里给的是
`private-user-images.githubusercontent.com/…<uuid>.png?jwt=…` —— GitHub 自己的
CDN 域名，**字节直出、不用跳**。官网的图快，快就快在走的是这条直路，所以这一版
把它**原样留着当主路径**，只把不带签名的那份（`user-attachments/assets/<uuid>`）
记在旁边当第二条路 —— 那份要先吃一个 302 才到 S3，多一趟往返、多一次握手。

签名 5 分钟有效带来的两个坑：渲染完**立刻**预热（趁签名还热），
以及缓存不再按整条 URL 记（见下一节）。

## 同一版里还有：预热带回来的字节，得存进同一个抽屉

上面两条官方线路是**同一份字节**，可缓存以前是按整条 URL 做 key 的。带签名的
地址每 5 分钟、每次请求都不一样，于是：

> 预热按 CDN 地址下好一份 → 加载时签名已经换了 → 缓存里没有 → 又下第二份

**预热带回来的那一趟等于白做**，用户滑到的每一张都还在现拉。

现在缓存 key 改成认地址里那个 **uuid**（`asset-<uuid>`）：两条官方地址落到磁盘上的
**同一个文件**，谁先下好谁说了算，另一个直接命中。下载锁也按 uuid 走，不会一个在
下载、另一个同一时刻也在下。没有 uuid 的地址（README 的 raw / camo / 头像）原样记，
不受影响。

## 同一版里还有：图片不再被我们「接走」—— 接走的那条路反而更慢

从 v1.2.9 起，图片比更早的版本慢：加的东西越来越多（缓存、预热、快车道），
体感却在往回走。真因不在缓存，在**「接管」这件事本身**。

v1.2.9 之前，图一直是 WebView 自己拉的 —— Chromium 的网络栈，HTTP/2 多路复用、
TLS 会话复用、它自己的 HTTP 缓存（304）、以及**边下边渲染**。v1.2.9 加了 `ImageProxy`
之后变成「WebView 要图，我们全接过来自己下」，而一旦被接住，Chromium 就不再发它自己
那趟请求 —— **等于把快车道换成了慢车道**（HTTP/1.1、只有 gzip、整包到齐才出第一帧、
还同步占住 WebView 有限的几个 IO 线程，一张慢图把后面排队的图一起拖住）。

现在改成**只接得住的才接**：

- 磁盘上**已经有** → 接，零网络
- 磁盘上没有、匿名就能拿到 → **放手**，交回 WebView 自己拉（它那套比我们快）
- 非带令牌不可的（私有仓库的图，WebView 手上没令牌）→ 才由我们来，而且是**学着来的**：
  第一次撞 404 补令牌成功后记下这个仓库，以后首趟就带，连那趟 401 都省了

预热也学会了让路：延后 1.2 秒再动（等屏幕上的图先拉完）、从 3 条并发改成 1 条、
并且**不收屏幕上的图**（它们此刻正由 WebView 拉，再下一遍是同一份字节买两次单）。

同一份附件还补了「双路竞速」：主路超过 2 秒没出图就把备用路点着，谁先回来用谁 ——
不用再等主路走到超时（十几秒）才换。主路先到的话第二趟压根不发起，快图不付两份流量。

## 同一版里还有：点议题里的图片，看的是大图；长按，才是打开那个页面

议题里点一张截图，弹出来的不是大图，是一个顶栏写着 GitHub、下面一片白的窗口
（`github.com/user-attachments/assets/…`）。两个原因叠在一起：

1. 官方渲染的正文把上传的截图包在 `<a target="_blank">` 里，而 App 的外链委托挂在
   document 的**捕获阶段**，跑在图片自己的 `onclick` 之前 —— 一点图片，先被外链
   委托接走、把内嵌浏览器打开，「查看大图」永远轮不到出场；
2. 链接规整还把附件地址站内化成了 `#/user-attachments/assets/…`，可它不是站内
   页面，Router 不认识，最后照样掉进那个内嵌窗口。

现在：**点图片 = 查看大图**；**长按图片（约半秒）= 打开它指向的那个页面**；
点图片边缘（链接本体）仍是打开页面 —— 行为没丢，只是不再抢「看图」的默认位。
附件地址也从站内化规则里摘了出来，它本来就该是外链。

## 同一版里还有：收藏夹能分类了 —— 隔层就长在收藏夹里

官方客户端的「已添加星标」里有一层「我的列表」（Lists），把 Star 过的仓库
归进不同分类。这个功能 GitHub 至今没有开放 API（REST 里翻得到 `/user/starred`，
翻不到任何 list 端点），所以这版照着官方的交互做成了**本机功能**，并且直接
**长在收藏夹里**，不另立入口：

- 切到「收藏夹」→ 顶部多一排**横滑分类**：全部收藏 / 你建的各个列表 / ＋新建；
  点哪个看哪个，长按某个分类可以重命名、删除（删除要二次确认）；
- **长按仓库条目**（或仓库页「更多」菜单里的「加入列表」）弹出勾选层：
  勾上 = 归进这个分类，再点 = 移出，勾完弹层不关，可以连着归几个；
- **归进分类的仓库自动也算收藏** —— 单击「收藏」按钮的老习惯一点没变；
  从分类里移出不影响收藏，从收藏夹移出也不影响分类；
- 分类里存的是仓库快照（名字 / 描述 / 星数 / 语言），点开先画快照再悄悄刷新，
  断网也不会白屏。

数据保存在这台设备上（按登录账号隔离），不占 GitHub 的任何请求额度；
换设备不跟着走 —— 这是「官方没开 API」之下唯一不偷密码、不走第三方的做法。

## 同一版里还有：已读通知，这次是真的能删干净了

「通知 → 已读」里点删除，通知当时没了，**一刷新又全部回来** ——
这个幽灵现象查到最后，根子比想象深：

删除动作其实一直是成功的（GitHub 的「标记 Done」返回 204，没毛病）。
真正的坑是 **GitHub REST API 不过滤 Done 状态**：标了 Done 的通知，
拉通知列表（`all=true`）时**照样原样返回**，而且返回数据里没有任何
字段能认出它已被 Done（官方最新的 API 版本也没加）。网页版收件箱
用的是带 `is:done` 过滤的内部接口，第三方用不了 —— 所以「已读」
列表一刷新，刚删的全回来了。

REST 层面无解，这版用**本机记账**补上：

- 删除成功的通知记进本机「已清除清单」（按账号隔离，最多 500 条），
  渲染列表时自动挡掉 —— 删除、刷新、重启 App，都不会再回来；
- Done 之后那个议题/PR 有了新动静，GitHub 会把它**复活成未读**送回
  收件箱 —— 未读的一律放行，新消息一条不漏；
- 菜单新增**「清空已读」**：一键把所有已读通知标记为 Done 并记账，
  未读通知一根汗毛都不动；
- 多选删除只移除真正成功的条目，真失败的留在列表里告诉你；
- 顺带治好一个哑巴病：「点开通知后还是未读」—— 单条标已读之前
  用错了请求方法（PUT），改回文档的 PATCH 后真正生效。

## 同一版里还有：发布列表支持长按删除

仓库页「发布」标签里，以前只能新建发布，想删掉一个发错的版本、
或者给已经发出的版本补传漏掉的 APK，都得去网页版操作。现在
**长按任意一条发布**弹出菜单：

- **上传 APK 附件** —— 从手机里选一个文件直传到这条发布，
  走和创建发布同一条原生二进制通道（单个不超过 200MB，
  APK / AAB / ZIP 等任意文件都行）。如果这条发布里已有同名附件，
  会先删旧的再传新的，不会出现两份同名文件；传完自动刷新列表；
- **删除此发布** —— 危险确认（红色按钮、写明会连带删掉几个附件）
  后调用官方接口删除；删完这条就从列表里消失，全删光自动回到空态；
  git 标签会保留（GitHub 的规矩：删 Release 不删 tag）；
- **查看发布详情** —— 和点条目进去是同一个页面；
- 没有仓库写权限时，长按只提示「需要仓库写权限」，不出菜单 ——
  看得见管不着的按钮只会招人烦。

手势和通知、收藏夹是同一套：**点一下照常进详情，长按 550ms 才出菜单**
（比标准 500 稍长，快滚列表不容易误弹；长按松手带出的那次误触点击
会被吞掉，不会串进详情页）。

## 同一版里还有：两步验证器（TOTP）—— 手机上直接出 6 位动态码

登录 GitHub、Google 这类开了两步验证的网站，除了密码还要填一个
**每 30 秒变一次的 6 位动态码**。以前得切到另一个验证器 App 去看，
现在 GitLite 自己就能算：

**入口** —— 「我的 → 两步验证器」，不占底部标签页。密钥只存在你手机上，
算法也在本机跑，**不联网、不需要登录 GitHub**，飞机上照样出码。

**添加账户的三种方式**：

- **扫一扫** —— 对准网站上的二维码，自动识别、自动填入，
  实时码立刻开始跳动；
- **从图片识别二维码** —— 先把二维码截图存下来，再从相册选图；
- **从剪贴板粘贴** —— 网站二维码下面通常有一行「密钥」或
  「手动输入」的字母数字，复制过来粘进去就行。

二维码识别是**自己写的纯 JS 解码器**，没有引第三方库 —— 定位图案、
透视校正、RS 纠错都是本仓代码，整包只多了几十 KB。

**后台也能看** —— App 退到后台时，通知栏会自动常驻一个实时刷新的动态码，
回到 App 里自动收起；一个账户都没添加时不占通知栏。这件事不需要去设置里
开开关，本来就是跟着账户走的。

> 顺带修掉两个真机上才会显形的问题：
> ① 扫码按钮**根本不显示** —— 选文件的方法挂在 `window.Native` 上，
> 代码里却写成 `window.API`，于是可用性自检恒为假，按钮被直接隐藏；
> ② **点保存没反应** —— 保存按钮在弹层的 `.sheet-foot` 里，而绑定代码
> 只在 `.sheet-body` 里找它，查到 `null` 后抛异常中断，处理器从未挂上。

**密钥只存在这台设备上**，卸载或清除数据后就没了。重要账户建议
同时在网站保存一份恢复码，免得手机丢了进不去。

版本号只动第三位（1.2.13 → 1.2.14），按 README 的规矩属于**可选更新**。
**请更新这一版**：保持 1.2.13 的话，App 会认为你已是最新版本，
拿不到这个修复。

---

# GitLite v1.2.13（免费翻译引擎扩容）

这一版只动翻译引擎，没有界面改动。

## 免费引擎从 2 家扩到 5 家

以前真正在跑的免费引擎只有**有道匿名接口**和 **MyMemory**（有日限额，垫底兜底）。
可选项其实早就写好了 —— DeepL、Google、设备端（离线）—— 但被一句
「海外 / 需探测的引擎不进自动池」挡在外面。

当初挡得有道理：国内连 DeepL / Google 大概率不可达，设备端翻译在 WebView 上
直接不响应。一组文本摊上它们，整页就得陪着等满 15 秒的连接超时。

这次放回来，代价用三重措施兜住：

| 措施 | 作用 |
| --- | --- |
| **3 秒专属闸门** | 这三个引擎单独一道 3 秒超时，不是全局的 15 秒。3 秒没结果就判失败，立刻交给下一家接力 |
| **权重垫后** | 有道 5 / DeepL 4 / Google 3 / 设备端 2 / MyMemory 1。页面组数少时它们根本轮不到，组数多时只占小头 |
| **连续失败摘牌** | 真派到又没翻出来，走 `poolFail`，连续几次就把它摘出转轮，损害只落在头几组 |

## 付费优先

有道开放平台（权重 8）、小牛翻译（7）、百度（6）排在免费引擎之前。
不是靠 if 判断，是靠各家自己的 `ready()`：**没填密钥就不进池**，
填了就自动当主力。所以免费用户看到的顺序是：

**有道 → DeepL → Google → 设备端（离线）→ MyMemory（兜底）**

顺序实际由 `share` 权重决定（转轮按权重降序展开），不是只看 `ORDER` 数组。

## 同一版里的另一项：首屏竞速

最靠近视口的那组文本同时交给两家，谁先回来谁占坑，慢到那家的译文照样写进
共享缓存给后面几组用。改善的是**长尾**（「有时候特别慢」的那一半），不是中位数。

版本号只动第三位（1.2.12 → 1.2.13），按 README 的规矩属于**可选更新**。

---

# GitLite v1.2.11（液态玻璃：背景真的会弯）

这一版**没有任何新功能**，只换了一件事：玻璃的材质。

以前的顶栏、底栏、弹层、卡片是**毛玻璃**——背景先糊掉（`blur` 20~30px）再透上来。
柔和是柔和，但有个硬伤：**背景内容本身不弯折**。水下的东西平着过去，再怎么看都不是水。

液态玻璃（liquid-glass）走另一条路：用内联 SVG 位移滤镜把背景**扭过来**，
玻璃给用户看的不只是「透」，而是「折射」。

版本号只动第三位（1.2.10 → 1.2.11），按 README 的规矩属于**可选更新**：
装了 v1.2.10 的会收到提示，不更也能继续用。

---

## 一、为什么必须整套换

一句话的物理约束：

> **模糊是折射的天敌。blur 超过 6px，形变就糊得看不见了。**

原来的顶栏是 `blur(20px)`、底栏 `blur(26px)`。**直接把位移滤镜叠上去不会有任何视觉效果**，
水面当场死掉。所以这不是「加个效果」，是整套材质取值倒过来：

| | 以前（毛玻璃） | 现在（液态） |
|---|---|---|
| 模糊量 | 20~30px | **3px**（必须 ≤ 4px） |
| 面罩透明度 | .62 | .30 |
| 噪点 | .22（毛玻璃的灵魂） | **.06**（液态的敌人） |

噪点从 .22 压到 .06 是关键：水面看着是水，全靠背后那块**扭曲的图案看得清**，
铺一层颗粒上去等于给它蒙雾——GPU 每帧照旧算位移，肉眼什么都看不见。
留 .06 只是防止大面积渐变出现色带。

## 二、一个差点让整件事白做的前提

**原来的背景是全不透明的。**

```css
.card { background: var(--bg); }        /* #ffffff 实色 */
.list { background: var(--bg); }
/* 画布 --canvas 也是实色 */
```

实色透实色——不管挂什么滤镜，输入都是同一块颜色，把纯色扭多少像素它还是纯色。

所以先给画布铺了一层能被折射的内容：

- 三团很淡的径向色晕——提供大块明暗变化
- **一层极淡的斜纹**——这是关键。折射看不看得出来取决于背后有没有高频图案，
  光是平滑渐变，扭了也看不出来
- `background-attachment: fixed`——让背景不跟着滚，卡片从它上面滚过去时图案相对移动，
  才有「内容从水面下流过」的观感

深色模式配了另一组更冷的色晕。

## 三、覆盖范围，以及两处刻意的例外

顶栏、底栏胶囊、弹层、提示条、列表卡片统一到同一套语言。

其中两处**故意不一样**：

| 元素 | 为什么降力度 |
|---|---|
| 弹层（`.sheet`） | 它是要静下来读的东西，底下全是扭动会累。折射力度减半、面罩加厚，再补一层 `brightness(1.18)` 抵消遮罩的压暗 |
| 列表卡片 | 惯性滚动时每帧都要为每张卡片重算位移贴图，若干张同屏就是「每帧 × 张数」——这是实打实的掉帧，不是理论顾虑 |

另外两处小改：

- 面罩变薄、噪点去掉之后，撑住玻璃形状的就只剩边缘那两道 inset（上缘受光、下缘背光），这次把它加重了。
- 按压动效换成弹簧曲线 `.34,1.56,.64,1`（末段 >1 会冲过头再收回）。**列表行不加**：
  它在 `overflow:hidden` 的卡片里，缩放会被裁出白边，一行缩放还会顶着相邻行，整列看着在抖。

## 四、踩到的两个 CSS 陷阱

**陷阱一：含 `url()` 的折射行不能包进 `var()`。**

把 `saturate(...) blur(...)` 抽成变量省几行——不行。自定义属性一旦替换出的值无效，
该声明就是 *invalid at computed-value time*，属性会掉回 `inherit/initial`，
**不会**回落到同属性的前一条声明。老 WebView 会直接得到一个「没有 backdrop-filter」的顶栏，
而不是兜底。字面写的话，不认的引擎当作解析失败整条丢掉，兜底自然留下。

于是每个元素写成四行：

```css
backdrop-filter: saturate(...) blur(20px);            /* 兜底 */
-webkit-backdrop-filter: saturate(...) blur(20px);    /* 兜底（老 WebView 只认前缀） */
backdrop-filter: url(#lens) saturate(...) blur(3px);  /* 真折射 */
-webkit-backdrop-filter: url(#lens) saturate(...) blur(3px);
```

**陷阱二：`<defs>` 不能用 `display:none` 藏。** 被隐藏的元素不进渲染树，
引用它的滤镜会整条失效，玻璃会悄悄退化成「一层几乎不糊的半透明面」——
所以改用 0 尺寸 + 绝对定位躲起来。

## 五、性能（这句是真话）

液态玻璃是三档玻璃里最贵的一档：`backdrop-filter` 要逐帧重算它覆盖的那块背景，
位移滤镜更贵。已经做了两处降级（列表走 soft 档、朴素样式的隔离完好），
但**中低端机型上滚动变卡是有可能的**。

真觉得卡：**设置里关掉「iOS 风格」**，立刻回到从前的实体栏 + 纯色背景。
这个开关这次一行没动，是改动的第一约束。

---

## 附：改动清单

| 文件 | 变化 |
|---|---|
| `app/src/main/assets/web/index.html` | +26 行：内联两片位移滤镜 `#lens` / `#lens-soft` |
| `app/src/main/assets/web/css/app.css` | +173 行：材质取值、背景层、折射回落、弹簧曲线 |

**Java / Kotlin 一行未动。** 全部改动隔离在 `html[data-nav="glass"]` 这条轴上，
朴素样式完全不受影响（有脚本逐条校验）。


## 这一版还做了什么：探索页换成官方趋势榜

「今日 / 本周 / 本月点来点去，内容都不变」—— 这不是刷新慢，是**口径错了**。

以前的趋势榜走搜索接口 `created:>某日 sort=stars`，排的是 star **总量**。
总量是缓慢累积的量，排序天生就稳：实测 7 天窗口往后滑一天，top10 里
仍有 7 条不动。加上顶部「热门仓库」那 5 条写死成 `stars:>50000`，
既不认时间范围也不认语言，怎么看都是同一张脸。

官方 Trending 排的是**窗口内 star 增量**，GitHub 从没给过公开 API，
只有 github.com/trending 这一个入口 —— 这一版直接抓它，和网页版同一口径：

- **今日 / 本周 / 本月** 现在真的对应官方的 daily / weekly / monthly
- **每条直接写出增量**：`+2,716 今日`，就是官网上那句 "2,716 stars today"
- **语言筛选照旧**：Python / Rust / Kotlin… 切过去就是官方对应语言的榜
- **抓不到会兜底**：退回原来的搜索榜，并在顶部写明「这是按 star 总量排的兜底榜」，
  不让人对着空页面猜是不是网络坏了

那条永远不变的「热门仓库」删掉了。
