# GitLite

一个**轻量的 GitHub 安卓客户端**：能读代码、能改文件、能管议题和合并请求、能触发和查看 Actions、能下载 Release，
界面干净、不装更新器、不做遥测、不塞应用商店那套东西。

- 包名：`com.githublite.app`　应用名：**GitLite**
- 版本：`1.2.102`（versionCode `1002102`）
- 最低支持：Android 7.0（API 24）　编译/目标：API 34
- 安装包：arm64-v8a（App 内无任何 `.so`，与架构无关，arm64 设备直接可装）

> 本项目是 [Buwrt/githup](https://github.com/Buwrt/githup) v1.2.21 的定制分支。
> 上游原始说明保留在 [`README-upstream.md`](README-upstream.md)，这里写的是**这一版实际能做什么**。

---

## 一、能做什么

### 1. 浏览

- 首页：只放「我挑出来的仓库」——议题统一去「我的议题」页（可切待处理 / 已完成 / 全部，可按标题、仓库名、`#编号` 本地筛选）；探索页：发现（热门仓库 / 精选列表）+ 活动
- **活动流按勾选加载**：只取当前勾选的分类（公告 / 发行版 / 星标 / 仓库 / 关注 / 建议），
  勾选一变立刻补拉缺的那部分；取消勾选只重画、不再发请求
- **活动窗口可调**：默认只显示最近 **15 天**，可在「活动筛选」面板里改成 1～90 天；
  所有分类共用这一个窗口（「建议」的搜索条件也按它现算）。这一项存在本地，
  **清缓存不会动它**
- 搜索（仓库 / 用户 / 议题 / 代码）、通知、我的
- 仓库：代码树、文件预览（带语法高亮的代码 / 图片 / Markdown 渲染）、分支切换、目录逐层进入
- 代码视图：行号栏宽度按位数自适应、Tab 按 4 格、可切「不换行」横向拖；
  超长文件只渲染前 4000 行并提示「仅显示前 N / M 行」（再往下请下载源码）
- 提交：历史列表、单提交详情（变更文件 diff、增删行统计）、新版 check-runs 与旧式 statuses 同块展示
- 议题 / 合并请求：列表与筛选、详情、评论、表情回应（Reactions）、标签、里程碑、指派人
- **「我的议题 / 我的 PR」**：待处理 / 已完成 / 全部三档（切档只换当前这一条历史，
  返回键不会倒着走一遍），顶部一个输入框按标题 / `owner/repo` / `#编号` 本地筛
- **统一的列表面板**：「我的议题 / 我的 PR」「我的 Gist（我的 / 已 Star）」「账号名下
  概览 / 仓库 / Star / Gist / 动态 / 粉丝 / 关注 / 组织」各档共用同一副骨架
  （分段 + 搜索 + 列表 + 骨架 / 空态 / 零命中提示，见 `UI.listPanel` / `UI.listState` /
  `UI.filterRows`）。切档一律 `Router.replace`，不压历史；看自己时不再铺头像、简介、
  关注按钮那整块资料卡，「编辑资料」入口收进右上角菜单
- **我的仓库 / 我的 Star / 我的组织 / 我的粉丝 / 我的关注**：从「我的」页并列点进来的
  五份列表，进去不再顶一排八个 tab（两层入口叠着），标题就是档名；返回一步回「我的」。
  层级统一为「首页 / 我的 → 这一份列表 → 单条详情」，深度由 `Router.go` 记账，
  裸 `<a href="#/…">` 这种绕过记账的入口已全部改掉；深度为 0（外部链接直达）时返回
  落回「我的」而不是被甩回首页
- 合并请求：文件级 diff、提交列表、评审、Checks（检查项逐条 + 外部链接）、合并 / 关闭
- 其他子页：Actions、Releases、贡献者、分支、标签、Stargazers、Watchers、Forks、里程碑、协作者、仓库设置

### 2. 改代码

不用克隆、不用终端，直接走 GitHub 官方接口改远端（单文件走 `contents`，批量改路径走 Git Data）：

- **编辑文件**：`PUT /contents` 带 `sha`（拿不到 sha 会明确提示改用「编辑」或网页端，不硬覆盖）
- **新建 / 删除文件**：同一个 `contents` 接口，新建不带 `sha`
- **重命名 / 移动文件或文件夹**（长按菜单）：这类批量改路径走 Git Data —— `POST /git/blobs`
  → `POST /git/trees`（以 `base_tree` 为底）→ `POST /git/commits` → `PATCH /git/refs/heads/*`，一次提交
- **上传附件**：图片/文件贴到议题、评论、Release 说明里
- **新建 / 删除分支与标签**（Git Data refs，不产生额外提交历史）

### 3. 议题与合并请求

- 新建议题（支持仓库自带的议题模板）、评论、编辑、关闭 / 重新打开
- 表情回应、任务清单勾选
- **议题转移到其它仓库**
- 合并请求：评审（批准 / 请求修改）、按文件查看 diff、合并 / 关闭 / 转草稿

### 4. Actions

- workflow 列表、运行历史、运行详情（逐 job、逐 step 的日志）
- **手动触发 workflow**：自动读取 `workflow_dispatch` 的 inputs（字符串 / 布尔 / 选择），选分支后运行
- **重跑全部作业 / 重跑单个 job / 取消运行**
- **构建产物（artifacts）列表与下载**

### 5. Release

- 版本列表、详情、说明正文渲染
- 资源文件下载（走多通道加速）
- **长按菜单编辑发布详情**（标题、说明、预发布 / 最新标记），对应网页版的编辑发布页

### 6. 下载

- 多通道下载 + 自动换道（内置 2 条镜像通道「云析通道 / 加速4」，其余全部可自建，官方直连始终排在候选首位）；**测速样本地址可自定义**（默认用本项目自己的 Release 附件），填错或取不到会自动退回默认
- **通道管理**：新增、修改、删除、排序，全部通道都能改；面板里按钮在上、清单在下
- **下载设置**（通道管理面板按钮组）：测速样本地址 + 两个换道刻度，一页改完
- **换道刻度可调**：慢阈值（默认 200KB/s）与「进度保护速度比例」（默认 0.5）在「下载设置」面板里直接改，改完下一个监控拍生效，不用重装
- **通道测速**：通道清单上方一行「下载通道测速」，打开就量**一轮**、量完即停（想再量点「重新测速」）；「不可用」逐行判定为红，不受其它通道结果影响；只测不改，手动选通道的功能已移除
- **候选顺序固定**：官方直连打头、镜像兜底；「通道策略」三档（镜像优先 / 官方优先 / 只走官方）已移除
- 断点续传、失败自动换通道、下载进度通知
- **下载管理页实时显示进行中的任务**：进度百分比、当前通道、可取消（含 App 自取的 Release 附件）
- **Release 附件 / 源码包 / 构建产物由 App 自己流式下载**：不依赖系统下载器
  （部分 ROM 会静默拒绝），中间跳到 GitHub 的签名地址时自动摘掉令牌，
  下载文件头不对（代理回的错误页）会换下一条通道。
- 保存到设置里指定的目录（默认 `Download/GitLite/`），**不按来源再分子目录**；图片可存相册 `Pictures/GitLite/`

### 7. 翻译（只翻正文，不乱翻代码）

- **只翻「正文」**：仓库简介、Markdown 正文（README / 议题 / PR / Release 说明）、个人简介
- **自动跳过**：代码块、行内代码、文件路径、commit SHA、`@提及`、URL、徽章
- **流式翻译**：分段请求、译好一段替换一段，不用等整篇
- 引擎：**百度翻译**（自填 APP ID 与密钥）、**DeepL 官方 API**（自填 Key）、**MyMemory**（免密钥兜底，有日限额）；
  只需海外网络才能用的免费通道（Google 等）与其它要密钥的引擎已整体移除
- **自动选择**：多个引擎协作分段翻，某一段失败就改派别家；引擎**不会被自动停用**，
  频繁失败才在完成时提示一句「失效引擎：DeepL API（2 次），已自动换下一个」（限频，不唠叨）
- **引擎管理**：可停用 / 启用某个引擎、可排序（排序即调用优先级）；整页翻不出结果时静默保留原文，
  后台照常退避重试，不弹「没有可用的翻译引擎」
- 关闭「自动翻译」时自动清空译文缓存

### 8. 我的 / 设置

- 资料卡：头像与用户名右侧是两列统计 —— 仓库（含私有）/ 粉丝、**收到 Star** / 关注、
  **被 Fork** / Star、Gist；Gist 数是公开 + 私密之和（只放 secret 的账号不再显示 0）；
  用户名旁可复制主页地址
- 资料编辑（昵称、简介、公司、地区、博客、社交账号）、新建仓库、新建 Gist
- 「管理我的 GitHub」面板：我的仓库 / Star / 议题 / 我的 PR / Gist / 组织 / 通知 / **最近动态**（推送 / Star / Fork / 建删分支 / 议题 / PR …）
- **清除缓存**：面板先摊开账目（可清理多少 / 保留多少），点清除后原地刷新数字；只清「后加载的数据」，
  **保留登录态与所有设置项**（翻译引擎 Key、下载设置、活动窗口天数这类都算设置）
- 设置：主题（跟随系统 / 亮 / 暗）、语言（中 / 英）、翻译、下载、API 配额查看
- 「关于」页只有应用名、版本号与仓库地址（检出更新版时才多一块版本提示）

### 9. Gist（代码片段，对齐网页端）

- **列表**：我的 / 已 Star 两档，按 100 个一页往后翻（最多 5 页），可本地筛选；长按出操作菜单
- **详情**：每个文件一段高亮代码 + 复制；超过 1MB 的文件正文走 `raw_url` 补取（以前是空白块）
- **多文件编辑**：一个 Gist 里的文件能一起改 —— 新增、改名、**删除**（`files[name] = null`），
  没动过的文件不进请求；可见性创建后不可改，编辑时显示为只读状态而不是摆设按钮
- **评论**：可读可写（`POST /gists/:id/comments`），发完立刻刷新计数
- **操作菜单**：编辑 / 删除、**Fork 到我的 Gist**（`POST /gists/:id/forks`）、
  **下载 ZIP**（`gist.github.com/:id/download`，没有 REST，走内置下载器）、
  **复制嵌入代码**（`<script src="…/:user/:id.js">`）、Star / 取消 Star、**复制克隆地址**、
  **复制单文件直链**、**修订历史**、在浏览器打开、分享（修订历史紧挨着「在浏览器打开」，同属第二组）
- **修订历史**：`/gists/:id/commits` 列版本（SHA、时间、增删行数），点进去用 `/gists/:id/:sha`
  看那一版全文。GitHub 没有 gist 的 diff 接口，所以这里**只做「列版本 + 看全文」**，不做逐行对比

---

## 二、这一版刻意没有的东西

| 去掉的 | 原因 |
| --- | --- |
| 应用内更新 / 强制更新弹层 | 自建包不需要，也避免「下载一个包再拉起安装器」这条链路 |
| 需要密钥才能用的翻译引擎 | 开箱即用优先，付费引擎只留 DeepL（自己填 key） |
| 「应用库」（内置应用推荐） | 与客户端本职无关 |
| 局域网同步 | 用得少、维护成本高 |
| 新手引导 | 首屏直接是内容 |
| 两步验证器（TOTP） | 安全敏感的本地密钥存储不适合塞在客户端里 |
| 错误日志与诊断上报 | 不做遥测，日志不出设备 |
| 首页的「Star 本仓库换全速下载」门槛 | 下载通道无条件全速 |
| 「一键打包 APK」向导（v1.2.86 移除） | 它会替用户往仓库写 `.github/workflows/build-apk.yml` 并触发构建，
  而模板靠 `sed` / `find` 拼出来的 YAML 在多模块、多 ABI 工程上容易出错（还会改到 library 模块的版本号）。
  想要 CI 的人在网页端加工作流更可控；App 内仍可手动触发已有工作流、看日志、下产物 |

---

## 三、安装

1. 下载 Release 里的 `GitLite-<版本>-arm64-v8a.apk`
2. **如果装过旧版（包括上游 githup 或早期 GitLite），先卸载再装** —— 本版签名证书已重建，
   同包名不同签名无法覆盖安装。卸载会清掉应用内的登录态与设置（GitHub 上的数据不受影响）。
3. 首次启动在登录页填一个 Personal Access Token（勾 `repo` 即可；要用 Actions 触发再加 `workflow`）

---

## 四、构建

需要 JDK 17、Android SDK（build-tools 34.0.0、platform android-34）、Gradle 8.2。

```bash
# 1) 重算包内源码指纹（会写回 app/src/main/assets/web/js/api.js 的 SRC_SHA256）
python3 tools/gen-srcfingerprint.py

# 2) 打包 release
JAVA_HOME=/path/to/jdk-17 ANDROID_HOME=/path/to/android-sdk \
  ./gradlew :app:assembleRelease

# 产物
app/build/outputs/apk/release/app-release.apk
```

> `version.lock` 会校验 `versionName` / `versionCode` 与构建脚本是否一致，改版本号请连着改。

### 签名

`app/build.gradle` 的 release 签名读 `keystore/gitlite-release.jks` 与 `keystore/pass.txt`。

**这个仓库里没有私钥**：`.gitignore` 排除了 `keystore/`、`*.jks`、`*.p12`、`*.keystore` 与 `*.apk`。
自己构建时请用自己的密钥，例如：

```bash
keytool -genkeypair -keystore keystore/gitlite-release.jks -storetype PKCS12 \
  -alias gitlite -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=GitLite, O=GitLite, C=CN"
```

---

## 五、校验

本版发布包（`GitLite-1.2.102-arm64-v8a.apk`，1 225 996 字节）：

| 项目 | 值 |
| --- | --- |
| APK SHA-256 | `c4a7d3283cb1960d523ce971139ab2388e6a71c426d6ba78ee398da25a9a6674` |
| 签名证书 SHA-256 | `d824a1d40864aafc7e423cc074de6be584b4ac92b19420996403847d4981dd88` |
| 签名 Subject | `CN=GitLite, OU=Self Build, O=GitLite, L=Beijing, ST=Beijing, C=CN` |
| 包内源码指纹 SRC_SHA256 | `f16dea87bec98d6f24465ed908356f89357e304f337e44b6702208acb71c5cb8` |

自检：

```bash
shasum -a 256 GitLite-1.2.102-arm64-v8a.apk
apksigner verify --print-certs GitLite-1.2.102-arm64-v8a.apk
```

构建后建议顺手核一遍「包里的前端是不是最新的」（增量构建曾经把旧的 `page-user.js` 打进包里）：

```bash
python3 tools/verify-apk-web.py     # 逐字节比对 APK 内 assets/web 与源码，不一致非零退出
```

App 内不显示指纹（「关于」页精简过）；要核对，用 `unzip -p apk assets/web/js/api.js | grep SRC_SHA256` 与上表对照。

---

## 六、技术备注

前端是 `app/src/main/assets/web` 下的原生 JS（无框架、无构建步骤），Java 侧只做网络、下载、通知、
WebView 桥接与签名/指纹读取。请求层做了这些事：

- **ETag 条件请求**：缓存条目带 ETag，过期后带 `If-None-Match`，304 直接复用并续期
- **限流与重试**：429 / 403 + `Retry-After`、`x-ratelimit-remaining: 0` 自动等待；502/503/504 与超时退避重试
- **计数走 GraphQL**：issue / PR / star 总数一次 query 拿 `totalCount`，不再翻页数
- **raw 正文**：README、议题模板等用 `application/vnd.github.raw`，省掉 base64 与 JSON 包装
- **大响应不缓存**：正文超过 256KB 只走内存，不写持久缓存
- **统计接口的 202**：`/stats/*` 首次常返回 202（服务端现算），面板会等一会儿再取，不当成失败

---

## 七、许可与致谢

- 上游：[Buwrt/githup](https://github.com/Buwrt/githup)，本仓库保留其原始说明（[`README-upstream.md`](README-upstream.md)）与提交历史。
  上游仓库没有附带 LICENSE 文件，**商用或再分发前请自行确认授权**。
- 图标：GitHub Octicons（MIT）
- Markdown 渲染：marked（MIT）
- 本项目为第三方客户端，与 GitHub 官方无关；接口均走 GitHub 公开 REST / GraphQL API
