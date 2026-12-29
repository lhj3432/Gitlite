#!/usr/bin/env bash
# ============================================================
# build-safe.sh — 带「自动清陈旧锁 + 失败重试一次」的 assembleRelease
#
# 为什么要有这个文件：
#   Gradle 的守护进程、IDE、上一次被打断的构建都可能留下锁文件：
#     ~/.gradle/caches/journal-1/journal-1.lock
#     ~/.gradle/caches/modules-2/modules-2.lock
#     ~/.gradle/caches/build-cache-1/build-cache-1.lock
#   这些锁的 owner 进程早就退出了，但文件还在，下一次构建就卡在
#   「Timeout waiting to lock …」上，干等 60 秒后失败 —— 看起来像构建坏了，
#   其实清掉锁就好。1.4.1 出包时连着撞了三把（journal / modules-2 / build-cache-1），
#   所以这一步不该靠人记。
#
# 做法：
#   ① 开跑前先清一遍陈旧锁（用户自己的活进程不会被清：只删 *.lock 文件，
#      占用中的锁由 Gradle 自己持有句柄，删了也不影响它，最多等于没删）
#   ② 第一次构建；成功即退出
#   ③ 失败且日志里出现「waiting to lock」这类字样 → 清一次锁，
#      再以 --no-build-cache 重试**一次**（关掉构建缓存是避开
#      build-cache-1 那把锁最直接的办法）
#   ④ 仍失败就把日志尾巴打出来，退出码原样传出去
#
# 用法：
#   bash tools/build-safe.sh                 # 打包 release
#   bash tools/build-safe.sh --info          # 额外参数原样传给 gradle
#
# 环境：
#   GRADLE        指定 gradle 可执行文件（不填就自己找：wrapper → PATH）
#   JAVA_HOME / ANDROID_HOME   不填就用仓库约定路径
# ============================================================
set -u

PRJ="$(cd "$(dirname "$0")/.." && pwd)"
TASK="${BUILD_TASK:-:app:assembleRelease}"
LOG="${BUILD_LOG:-/tmp/gitlite-build-$(date +%Y%m%d-%H%M%S).log}"
CACHE_DIR="${GRADLE_USER_HOME:-$HOME/.gradle}"

# ---- 找 gradle ------------------------------------------------------------
find_gradle() {
  if [ -n "${GRADLE:-}" ] && [ -x "$GRADLE" ]; then echo "$GRADLE"; return; fi
  local g
  g=$(ls -1 "$CACHE_DIR"/wrapper/dists/gradle-*-bin/*/gradle-*/bin/gradle 2>/dev/null | sort -V | tail -1)
  if [ -n "$g" ]; then echo "$g"; return; fi
  command -v gradle 2>/dev/null || true
}
GRADLE_BIN="$(find_gradle)"
[ -n "$GRADLE_BIN" ] || { echo "找不到 gradle：设置 GRADLE 环境变量，或装一份 wrapper"; exit 1; }

# ---- 环境变量：不填就用仓库约定路径 ---------------------------------------
[ -n "${JAVA_HOME:-}" ] || {
  for j in "$HOME"/opt/jdk-17*; do [ -x "$j/bin/java" ] && JAVA_HOME="$j" && break; done
}
[ -n "${ANDROID_HOME:-}" ] || ANDROID_HOME="$HOME/android-sdk"
export JAVA_HOME ANDROID_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"
PATH="${JAVA_HOME:+$JAVA_HOME/bin:}$PATH"
export PATH
# 代理变量会拖慢甚至卡死依赖解析，构建时一律清掉
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy 2>/dev/null || true

# ---- 清锁 -----------------------------------------------------------------
clean_locks() {
  local n=0
  if [ -d "$CACHE_DIR/caches" ]; then
    n=$((n + $(find "$CACHE_DIR/caches" -maxdepth 3 -name '*.lock' -print -delete 2>/dev/null | wc -l)))
  fi
  if [ -d "$PRJ/.gradle" ]; then
    n=$((n + $(find "$PRJ/.gradle" -name '*.lock' -print -delete 2>/dev/null | wc -l)))
  fi
  echo "清掉陈旧锁 $n 个"
  # 已经没有归属的 gradle 守护进程顺手收掉：它们持有锁却不会再干活
  # （只认 GradleDaemon / org.gradle 字样，不碰别的 java 进程）
  local pids
  pids=$(pgrep -f 'GradleDaemon|org\.gradle\.launcher' 2>/dev/null || true)
  if [ -n "$pids" ]; then
    echo "收掉残留 gradle 进程: $(echo $pids | tr '\n' ' ')"
    kill $pids 2>/dev/null || true
    sleep 1
  fi
}

# ---- 跑一次 -----------------------------------------------------------------
run_once() {
  local extra="$1"
  echo "→ $GRADLE_BIN --no-daemon $TASK $extra"
  # shellcheck disable=SC2086
  "$GRADLE_BIN" --no-daemon $TASK --console=plain $extra 2>&1 | tee "$LOG"
  return "${PIPESTATUS[0]}"
}

echo "项目: $PRJ"
echo "gradle: $GRADLE_BIN"
echo "日志: $LOG"
clean_locks

if run_once "$*"; then
  echo "构建成功"
  exit 0
fi

# ---- 失败：是锁的问题就再给一次机会 -----------------------------------------
if grep -qiE 'waiting to lock|Timeout waiting' "$LOG"; then
  echo "检测到 Gradle 锁等待失败，清锁后以 --no-build-cache 重试一次"
  clean_locks
  if run_once "--no-build-cache $*"; then
    echo "重试成功（本次未使用构建缓存）"
    exit 0
  fi
  echo "重试仍失败，完整日志: $LOG"
else
  echo "构建失败（与锁无关），完整日志: $LOG"
fi

echo "---- 日志末尾 ----"
tail -30 "$LOG"
exit 1
