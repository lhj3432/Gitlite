# GitLite

**GitLite** 是一个轻量的 Android GitHub 客户端：界面是 WebView（HTML/CSS/JS 全在 `assets/` 里），
网络、下载、文件、通知这些能力由一层薄薄的原生 Java 桥暴露给前端。
没有 Kotlin，也没有任何第三方运行时依赖（`app/build.gradle` 的 `dependencies {}` 是空的），
安装包 1.2 MB 左右，不带 `.so`。

本仓库是 GitLite 定制版的**源码留档**：基于上游开源项目 `Buwrt/githup` v1.2.21 裁剪与增强而来，
应用名 **GitLite**，包名 **`com.githublite.app`**。上游原始 README 与变更日志原样保留在
[`README-upstream.md`](README-upstream.md) 与 [`CHANGELOG.md`](CHANGELOG.md)，其中提到的
「应用更新」「应用库」「需要密钥的翻译引擎」等功能在本版本中**已移除**，请以本文件为准。

- 当前版本：**1.2.21**（versionCode `1002021`）
- 系统要求：Android 7.0 及以上（minSdk 24 / targetSdk 34）
- 架构：**通用包**，不含原生库，arm64-v8a、armeabi-v7a、x86_64 设备都能装

## 下载安装

到 [Releases](../../releases) 下载最新的 `GitLite-<版本>-arm64-v8a.apk` 安装即可。

> **装之前请先卸载旧版本（包括上游 githup）。**
> 本版用的是重新生成的签名密钥，证书与任何旧包都不一致，覆盖安装会报「应用未安装 / 签名不一致」。
> 卸载会清掉应用内的登录态、设置项与下载记录（GitHub 上的数据不受影响）。

签名信息（自签名，仅用于本项目的自建包）：

| 项目 | 值 |
| --- | --- |
| 证书 Subject | `CN=GitLite, OU=Self Build, O=GitLite, L=Beijing, ST=Beijing, C=CN` |
| 证书 SHA-256 | `d824a1d40864aafc7e423cc074de6be584b4ac92b19420996403847d4981dd88` |

签名用的 `keystore/` 已在 `.gitignore` 里排除，仓库里没有私钥与口令。

## 功能

### 浏览与账号

- **首页**：个人信息卡，我的仓库 / Star / 议题 / PR / Gist / 组织入口，仓库动态流
- **通知**：未读角标、按类型筛选、一键已读；后台轮询新通知（可关）
- **探索**：热门仓库、按语言与主题筛选、用户与组织
- **搜索**：仓库、议题、PR、代码、用户、提交，支持排序与筛选
- **我的**：资料编辑、头像更新、新建仓库、最近动态、数据概览、清除缓存
- **登录**：网页 OAuth 设备流授权，或手填 Personal Access Token，令牌只存本机（`SecurePrefs`）

### 仓库

| 页面 | 能做什么 |
| --- | --- |
| 代码 | 目录浏览、文件查看（文本 / 图片 / 二进制）、Markdown 与代码高亮、单文件历史、分支与标签切换、文件下载、新建 / 编辑 / 删除文件 |
| 提交 | 提交列表（首行带 CI 状态徽标）、提交详情（改动统计、逐文件 diff、check-runs 与旧式 statuses） |
| 议题 | 筛选、详情、评论、表情回应、标签 / 指派 / 里程碑、编辑、关闭重开、**转移到其它仓库**、从模板新建、子议题 |
| 拉取请求 | 列表、详情、改动文件（自动翻页）、评审与评论、行内评论、合并 / 关闭、检查项汇总 |
| Actions | 工作流列表、运行记录、运行详情（job 与步骤、日志）、**重跑 / 重跑失败 job / 取消**、构建产物列表与下载、**手动触发**（含 inputs 与分支选择）、一键打包 APK 向导 |
| 发布 | 版本列表、发布详情、附件列表与下载、**长按编辑发布详情**（标题 / 说明 / 预发布 / 草稿） |
| 贡献者 / 分支 / 标签 | 贡献者排行；分支与标签列表，**可新建、可删除**（走 Git Data，不产生提交历史） |
| Star / Watch / Fork | 三个名单页，可取消 Star / Watch，可 Fork 到自己的账号 |
| 设置 | 仓库资料（名称 / 简介 / 网站 / Topics）、可见性切换、归档、协作者与邀请、危险区域 |

文件与文件夹**长按菜单**里还有重命名、移动（改路径）、删除、复制链接；
文件页顶部的编辑 / 复制 / 下载 / 分享收在「文件操作」菜单里，不再挤占工具栏。

### 仓库分析（官方 REST 接口）

设置页里的「仓库分析」与「分支与安全」两组面板：

- **流量**：最近 14 天的浏览、克隆、独立访客、来源站点、热门页面（需对该仓库的写权限）
- **统计**：最近 26 周提交、52 周「我 / 所有人」提交量、7×24 提交时段热力图、贡献者前 10
- **社区健康度**：官方 `health_percentage`，以及 README / 许可证 / 贡献指南 / 行为准则 / 议题模板 / PR 模板逐项勾选
- **GitHub Pages**：站点地址、发布来源、CNAME、强制 HTTPS、最近构建记录
- **分支保护**：受保护分支的具体规则（必需评审数与 CODEOWNERS、状态检查项、线性历史、强制推送、删除保护、会话解决、锁定、推送白名单）
- **Rulesets**：规则集列表与逐条规则明细

> `/stats/*` 首次请求常返回 **202**（服务端正在现算），面板会自动等待并重试，不会误报「读取失败」。

### 下载

- 多通道加速下载：内置若干加速通道，按可用性挑选，失败自动换道
- **通道管理**：可新增、编辑、删除、启用 / 停用任意通道，也能恢复默认
- 断点续传、任务列表、进度与速度、失败重试、完成后直接安装
- 下载目录 `Download/GitLite/`，图片保存到 `Pictures/GitLite/`

### 翻译

翻译只作用于**正文**：仓库简介、README 与文档内容、个人简介。列表页文字、按钮、代码块、
行内代码、文件路径、commit SHA、`@提及`、URL 都会被跳过，不会把代码和标识符翻坏。

- **流式替换**：译文按段落回填，不用等整页翻完
- **引擎**：Bing（免登录，国内直连）、MyMemory、Google、DeepL 官方 API（自填 Key）、
  设备端离线翻译、自定义接口；默认顺序 Bing → MyMemory → Google → DeepL → 设备端 → 自定义
- **引擎管理**：任意停用 / 启用引擎，拖动排序即调整自动调用顺序
- 已关闭的免费端点（Edge、有道演示接口、DeepL 网页版）标记为不可用并从候选里摘除
- 关闭「自动翻译」时同步清空译文缓存

### 其它

- 深浅色主题、中英双语界面
- 缓存：图片与接口响应分级缓存；**清除缓存**只清派生数据，保留登录状态与全部设置项
- 站外链接可内嵌浏览器打开，也可交给系统浏览器
- 应用内没有统计、埋点、崩溃上报

## 与上游 v1.2.21 的差异

**删除**

- 应用内检查更新 / 下载安装 / 强制更新弹层（`updater.js`、`version.json`、`Updater.*`）
- 需要自备密钥的翻译引擎（有道开放平台、百度、小牛）以及已失效的旧端点
- 「应用库」：读取设备已装应用并批量操作
- 局域网同步、新手引导、两步验证器（TOTP）、错误日志诊断上报
- 下载前的「给仓库点 Star 才全速」门槛
- 「关于」页只保留版本信息

**新增 / 增强**

- 文件页工具栏收进菜单；文件与文件夹长按可重命名、改路径
- 发布详情可编辑；代码页可新建 / 删除分支与标签
- 下载通道可增删改，多通道加速不再有 Star 门槛
- 「我的」页整理：数据概览移到通知下方，清除缓存独立成项并增强
- 仓库分析六件套（流量 / 统计 / 社区健康度 / Pages / 分支保护 / Rulesets）
- 提交状态：列表首行 CI 徽标、详情页合并展示 check-runs 与 statuses
- 用户最近动态时间线
- 翻译改为正文流式替换 + 段内保护；引擎可停用可排序；新增 Bing 免登录与 DeepL API 引擎
- 请求层按官方 API 优化：ETag 条件请求（304 复用且不占配额）、5xx 与限流退避重试、
  计数类一次 GraphQL 拿全、正文走 raw 媒体类型、PR 文件列表自动翻页

## 从源码构建

需要 JDK 17、Android SDK（build-tools 34.0.0 + platforms/android-34）、Gradle 8.2 及以上。

```bash
# 1) 重新计算前端源码指纹（写回 assets/web/js/api.js 的 SRC_SHA256）
python3 tools/gen-srcfingerprint.py

# 2) 构建 release
gradle :app:assembleRelease

# 产物：app/build/outputs/apk/release/app-release.apk
```

签名配置在 `app/build.gradle` 的 `signingConfigs.release`，读 `keystore/gitlite-release.jks`
与 `keystore/pass.txt`（两个文件都不在仓库里）。不配签名也能构建：去掉 `keystore/` 后
脚本会退回 debug 签名并给出提示。

## 实现说明

- **前端**：`app/src/main/assets/web/`，纯静态 HTML/CSS/JS，没有打包步骤，改完直接进包
  （`index.html` 引 23 个 JS；Markdown 用内置 marked，净化用 DOMPurify）
- **原生**：`app/src/main/java/com/githublite/app/`，21 个 Java 文件
  - `JsBridge`：前端调原生的唯一入口（HTTP、下载、文件、通知、剪贴板、图片保存等）
  - `Http`：连接池、超时、重定向，响应头以 JSON 回给前端
  - `DownloadChannels` / `ThrottledDownloader`：多通道选择与限速回退
  - `SecurePrefs`：令牌加密存储；`KeyTool` / `GuardKeys`：本地密钥与校验材料
- **请求**：REST v3 为主，计数与列表聚合走 GraphQL v4；统一在 `js/api.js` 的 `req()` 里做
  缓存（带 ETag）、重试与限流退避

## 已知限制

- 只能访问公开仓库与自己有权访问的私有仓库，范围取决于令牌 scope
- 流量与统计接口要求写权限，且官方只保留 14 天流量数据
- Rulesets 与分支保护在 App 内**只读**，修改仍需到网页版
- 大文件与二进制文件交给浏览器或系统查看器打开
- 没有真机自动化测试，改动靠静态检查（`node --check`、解包 grep）+ 无头浏览器打桩验证

## 致谢与许可

- 上游项目：[`Buwrt/githup`](https://github.com/Buwrt/githup)（v1.2.21，commit `4b924f4`）
- 图标：[GitHub Octicons](https://github.com/primer/octicons)（MIT）
- Markdown：[marked](https://github.com/markedjs/marked)（MIT）；净化：[DOMPurify](https://github.com/cure53/DOMPurify)（Apache-2.0 / MPL-2.0）

上游仓库未附许可证文件，本仓库仅作为个人定制构建的源码留档，不主张额外授权；
如需商用或再分发，请先联系上游作者取得许可。
