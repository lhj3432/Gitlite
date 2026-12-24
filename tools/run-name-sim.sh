#!/usr/bin/env bash
# 通道显示名（下载列表那一行）单测：必须是名字，不能是域名。
# 用法：bash tools/run-name-sim.sh（需要 android.jar 与 JDK，同 run-slow-sim.sh）
set -euo pipefail
cd "$(dirname "$0")/.."
AJ="${ANDROID_HOME:-/home/user/android-sdk}/platforms/android-34/android.jar"
JH="${JAVA_HOME:-/home/user/opt/jdk-17.0.21.1+2}"
[ -f "$AJ" ] || { echo "找不到 android.jar：$AJ" >&2; exit 1; }
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/stub/com/githublite/app"
cat > "$WORK/stub/com/githublite/app/BuildConfig.java" <<'JC'
package com.githublite.app;
public final class BuildConfig { public static final boolean DEBUG=false; public static final String APPLICATION_ID="com.githublite.app"; public static final String BUILD_TYPE="release"; public static final String VERSION_NAME="dev"; public static final int VERSION_CODE=0; }
JC
"$JH/bin/javac" -nowarn -encoding UTF-8 -cp "$AJ" -d "$WORK/cls" -sourcepath app/src/main/java \
    "$WORK/stub/com/githublite/app/BuildConfig.java" app/src/main/java/com/githublite/app/JsBridge.java
"$JH/bin/javac" -d "$WORK/sim" tools/NameSim.java
"$JH/bin/java" -cp "$WORK/sim:$AJ" NameSim "$WORK/cls"
