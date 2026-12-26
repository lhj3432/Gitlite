# GitLite v1.3.38（存储与死代码审计：清缓存之外没有多余文件，删掉 420 行无效代码）

> 这一版不改界面、不加功能。两件事：把「清缓存清不到的东西」逐个查清楚，
> 把「已经没人调用的代码」真正删掉。净减 420 行，包体从 972 195 字节降到 969 987 字节。
> 版本 1.3.38 / 1003038。

## 一、清缓存目标之外，只剩两样东西

| 落点 | 是什么 | 处置 |
| --- | --- | --- |
| `files/a` | 设置、令牌、自建收藏夹 | 用户数据，**不清** |
| `cache/b`（外部缓存） + `cache/` 内部缓存 | 下载残骸、APK 中转、图片代理、临时 | 清缓存整棵删 |
| `files/backdrop.jpg` | 背景图（设置的产物） | **刻意保留**：删了背景图就没了 |
| 各类 `.tmp` | 写到一半被杀留下的半截文件 | **新增启动清扫** `AppStore.sweepTmp` |
| 公共 `Download/GitLite/` | 用户下载的文件 | 用户的文件，不清 |
| `app_webview` | Cookie / LocalStorage / 缓存 | 缓存按子目录名清，登录态保留 |

`.tmp` 这一项以前没人管：设置文件（`a/prefs-*.json.tmp`）与背景图（`backdrop.jpg.tmp`）
都是「先写 `.tmp` 再 rename」，正常路径上会改名，进程恰好在 write 之后、rename 之前被杀就留在原地
—— 它既不是设置（不属于 `a` 的语义），也不在 `b` 里（清缓存碰不到）。现在启动扫 `a` 和 `files`
根目录，按 `.tmp` 后缀删干净。

## 二、删掉的代码

| 项 | 位置 | 为什么是死的 |
| --- | --- | --- |
| `Diag` 整个类 | `Diag.java`（整份）+ 110 处调用 | 「移除错误日志」之后它只剩空方法，调用点全是白跑；`downloadManagerState()` 是活的，搬进 `JsBridge` |
| 11 个字段 | `JsBridge` | `DL_CATEGORY_ISSUE/RELEASE`、`SP_DL_RECOVERED`/`RECOVER_GAP_MS`/`lastRecoverAt`、`SYNC_GAP_MS`/`lastSyncAt`、`pendingUpload{Id,Uri,Url,Headers}` —— 全项目只有声明那一行 |
| `META_SUFFIX` / `checked` | `ResumeDownloader` / `SecurePrefs` | 同上，只剩声明 |
| `window.Fingerprints`（61 行） + `.fp-*` CSS（61 行） | `page-detail.js` / `app.css` | 注释写着「关于页用这一套」，实际关于页 1.2.x 就精简成只剩版本信息，全项目无调用 |
| `Session.markEmbeddedBroken()` + `_embeddedBroken` 读点 | `api.js` | 无调用方，那个标志永远是 `false`，判断白做 |
| `UI.hasSheet()` / `SL.updateRepo()` | `ui.js` / `starlists.js` | 无调用方（后者的注释说「详情页刷新时调用」，早就不调了） |
| `Translate._needTranslate` / `_detectScript` | `translate.js` | 调试暴露，正式逻辑走内部同名函数 |
| 15 个文案键（中英各一份，30 行） | `i18n.js` | `common.*` 11 个、`lang.note`、`me.appSettings`、`stats.stars`、`stats.gists` |
| 2 条 CSS 规则 | `app.css` | `.skel-row.w60`、`.set-row .set-sub` |
| 9 条 import | 7 个 Java 文件 | `Build` 等，删除调用后才空出来的 |

## 三、顺手排除的「假死代码」（下次不用再查一遍）

| 看着没人用 | 实际在用 |
| --- | --- |
| `.av-20 … .av-80` | `'avatar av-' + s` 动态拼类名 |
| `_img / _list / _pick / _read / _runlogs / browserBatch` | 原生 `runJs("window.Native._xxx(...)")` 调用 |
| `lang.title / lang.switched / lang.switched.en` | 语言面板自己用（`i18n.js` 内） |
| `browser-cleanup.js` | 原生 `cleanScript()` 读文件注入 |
| `acceptNode` / `$$` / `countCache` / `buildFileCrumb` / `$n` | TreeWalker 回调、内部别名、IIFE |

接口两个方向也查了：71 个 `@JavascriptInterface` 方法**全部**有前端调用；
前端调用的 52 个原生方法**全部**存在，没有指向空处的调用。

## 四、验证

| 检查 | 结果 |
| --- | --- |
| 构建 | `BUILD SUCCESSFUL`，版本双重校验通过（1.3.38 / 1003038） |
| 包内前端 | 核对 35 个文件，0 个有问题 |
| 八页冒烟（首页/发现/搜索/仓库/Star/通知/我的/设置） | 无 pageerror，无 `undefined`/`NaN` |
| 「我的」页 + 启动页面板 | 行序不变，面板 13 项，选后同步 |
| 发布详情 / 提交详情 | 正常渲染（删掉 `Fingerprints` 后无影响） |
| 签名 | 证书 SHA-256 `d824a1d4…dd88` 与历版一致 |

---

# GitLite v1.3.37（「启动页」入口从设置页搬到「我的」页，紧贴「设置」按钮下方）

> 上一版把启动页的去向补齐到 13 个，但入口还藏在「设置」页里。这一版把这一行整体
> 挪到「我的」页 —— 就在「设置」按钮下面，右栏直接写当前去向。
> 版本 1.3.37 / 1003037。

## 一、位置变了，功能没变

| | 改前 | 改后 |
| --- | --- | --- |
| 入口 | 设置页第 6 行（要先进设置再往下滚） | 「我的」页 →「设置」按钮**下面**一行 |
| 右栏 | 显示当前去向 | 同上（仍取 `App.startTargets()` 那张表） |
| 面板 | 设置页内联一份 `UI.choose` | `App.startTabSheet()` 唯一一份 |
| 设置页 | 有这一行 | **删掉**，不留重复入口 |

## 二、为什么顺手收成一个函数

同一个选择面板如果在设置页和「我的」页各写一遍，加一个去向就要改两处、
改文案也要改两处 —— 迟早出现「这边写着首页、那边写着快捷地址」。
现在 `App.startTabSheet()` 一处实现，谁开都是它：读存档、给未登录的项拦一句
「请先登录」、写存档、重画当前页，全在这一处。

## 三、验证（无头，桩原生桥）

| 检查 | 结果 |
| --- | --- |
| 「我的」页行次序 | 清除缓存 → **设置** → **启动页** → API 配额 → 切换账号 → 关于 |
| 右栏当前值 | 存档 `hslink` 时显示「首页-快捷地址」 |
| 点开面板 | 13 项、2 条分隔线、当前项打勾 |
| 选「首页-快捷地址」 | 存档写成 `hslink`，那一行右栏立刻变成「首页-快捷地址」 |
| 设置页 | 已无「启动页」行（其余 9 行不动） |
| 开机跳转 | 上一版验证过的 10 个去向全部不变（仍走 `startDeferred`） |

## 四、包信息

| 项 | 值 |
| --- | --- |
| 版本 | 1.3.37 / `versionCode 1003037` |
| APK | 972 195 字节 |
| SHA-256 | `6598008e144a3409d3edf7aa5ee0eb17e8dfd0523f71beb6d6d10dbab4818b56` |
| 前端核对 | 35 个文件，0 个有问题 |
| 签名 | 未变 |
