#!/usr/bin/env python3
"""存储分层体检：所有落盘路径必须落在 A（{filesDir}/a）或 B（{externalCacheDir}/b）里。

为什么要这道检查：1.3.x 之前踩过两次 —— 壁纸存在 filesDir 根上（既不算 A 也不算
B，清缓存扫不到，用户以为清干净了其实还留着）；Star 收藏夹被写进 B，清缓存
一起删了。两次都是「路径就地拼出来」，没有任何一处能一眼看出它属于哪层。

规则（按严重度）：
  A/A_OR_B     走 AppStore.dirA() / dirB() / prefs() / prefsB() —— 正确
  LEGACY       老位置的迁移读取（filesDir 根）—— 允许，但必须带 `// @store-ok` 注释
  PLATFORM     WebView / 系统自己的目录（app_webview、code_cache、database）—— 允许
  PUBLIC       公共可见目录（Download、MediaStore、SAF 树）—— 需人工确认，默认不算错
  DELETE_ONLY  只做删除/统计的目录（清缓存时遍历）—— 允许
  UNKNOWN      ← 真正的违规：既不是 A/B，也没有正当理由

用法：python3 tools/check-storage-paths.py [--src app/src/main/java]
退出码 0 = 无 UNKNOWN。
"""
import os
import re
import sys

ROOTS = ('dirA(', 'dirB(', 'prefs(', 'prefsB(', 'DIR_A', 'DIR_B')
PUBLIC_HINTS = ('Download', 'MediaStore', 'getExternalFilesDir', 'DOCUMENT', 'tree_uri', 'DlDir')
PLATFORM_HINTS = ('app_webview', 'code_cache', 'no_backup', 'databases', 'getDatabasePath',
                  'app_webview', 'Cache', 'Code Cache', 'GPUCache')
DELETE_HINTS = ('deleteContents', 'deleteTree', 'probeCacheBytes', 'clearCacheDeep', 'duOf', 'purge(')
PATH_EXPR = re.compile(r'(getFilesDir\(\)|getExternalCacheDir\(\)|getCacheDir\(\)|getApplicationInfo\(\)\.dataDir|getExternalFilesDir)')
OK_MARK = re.compile(r'@store-ok')


def scan(src):
    unknown, legacy, platform, public, delete_only, ok = [], [], [], [], [], 0
    for root, _, files in os.walk(src):
        for fn in sorted(files):
            if not fn.endswith('.java'):
                continue
            path = os.path.join(root, fn)
            lines = open(path, encoding='utf-8', errors='ignore').read().split('\n')
            for i, line in enumerate(lines, 1):
                if not PATH_EXPR.search(line):
                    # 走 AppStore 的正规取用：本身没有裸路径，单独计数
                    if re.search(r'AppStore\.(dirA|dirB|prefs|prefsB)\(', line):
                        ok += 1
                    continue
                item = '%s:%d  %s' % (os.path.relpath(path, src), i, line.strip()[:110])
                if any(r in line for r in ROOTS):
                    ok += 1
                    continue
                ctx = '\n'.join(lines[max(0, i - 3):i + 3])
                if OK_MARK.search(line) or OK_MARK.search(lines[i - 2] if i >= 2 else ''):
                    legacy.append(item)
                elif any(h in ctx for h in DELETE_HINTS):
                    delete_only.append(item)
                elif any(h in line for h in PLATFORM_HINTS):
                    platform.append(item)
                elif any(h in line for h in PUBLIC_HINTS):
                    public.append(item)
                else:
                    unknown.append(item)
    return unknown, legacy, platform, public, delete_only, ok


def main(argv):
    src = 'app/src/main/java'
    if '--src' in argv:
        src = argv[argv.index('--src') + 1]
    unknown, legacy, platform, public, delete_only, ok = scan(src)
    print('[存储分层] 走 AppStore 的正规取用 %d 处' % ok)
    print('[存储分层] 老位置迁移 %d 处（带 @store-ok）' % len(legacy))
    print('[存储分层] 平台目录 %d 处' % len(platform))
    print('[存储分层] 公共目录 %d 处（人工确认）' % len(public))
    print('[存储分层] 只删不算 %d 处' % len(delete_only))
    for item in public:
        print('  ~ %s' % item)
    print('[存储分层] 违规 %d 处' % len(unknown))
    for item in unknown:
        print('  ✗ %s' % item)
    return 1 if unknown else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
