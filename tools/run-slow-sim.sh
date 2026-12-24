#!/usr/bin/env bash
# 「速度低于阈值却不换道」—— 直接跑真代码的单测。
#
# 做法：用 javac 把当前的 JsBridge.java（连同它依赖的同包源码）按 release 配置
#      编译到一个临时目录，再让 tools/SlowSim.java 用反射调里面**真正的**
#      slowToSwitch()，跑一批场景断言。
#
#   为什么不是「抄一份判定再模拟」：那样改完代码测的还是旧逻辑。
#   这里阈值常量、宽限期、进度保护线全部取自被测类自己那份，改一处立刻反映。
#
# 用法：
#   bash tools/run-slow-sim.sh
#   需要 android.jar（用来解析 android.* 符号，不会真的跑它们）。

set -euo pipefail
cd "$(dirname "$0")/.."

AJ="${ANDROID_HOME:-/home/user/android-sdk}/platforms/android-34/android.jar"
JAVA_HOME_DIR="${JAVA_HOME:-/home/user/opt/jdk-17.0.21.1+2}"
JAVAC="$JAVA_HOME_DIR/bin/javac"
JAVA="$JAVA_HOME_DIR/bin/java"

[ -f "$AJ" ] || { echo "找不到 android.jar：$AJ（export ANDROID_HOME=... 指定）" >&2; exit 1; }
[ -x "$JAVAC" ] || { echo "找不到 javac：$JAVAC（export JAVA_HOME=... 指定）" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# BuildConfig 是 Gradle 生成的，单独编会缺它；补一个占位（与下载判定无关）
mkdir -p "$WORK/stub/com/githublite/app"
cat > "$WORK/stub/com/githublite/app/BuildConfig.java" <<'EOF'
package com.githublite.app;
public final class BuildConfig {
    public static final boolean DEBUG = false;
    public static final boolean DEBUG_BUILD = false;
    public static final String APPLICATION_ID = "com.githublite.app";
    public static final String BUILD_TYPE = "release";
    public static final String VERSION_NAME = "dev";
    public static final int VERSION_CODE = 0;
}
EOF

echo "== 编译 JsBridge（当前工作树）=="
"$JAVAC" -nowarn -encoding UTF-8 -cp "$AJ" -d "$WORK/cls" \
        -sourcepath app/src/main/java \
        "$WORK/stub/com/githublite/app/BuildConfig.java" \
        app/src/main/java/com/githublite/app/JsBridge.java

echo "== 编译并运行 SlowSim =="
"$JAVAC" -d "$WORK/sim" tools/SlowSim.java
"$JAVA" -cp "$WORK/sim:$AJ" SlowSim "$WORK/cls"
