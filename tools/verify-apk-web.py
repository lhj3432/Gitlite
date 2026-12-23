#!/usr/bin/env python3
"""打包后核对：APK 里的 assets/web 必须与 app/src/main/assets/web 逐字节一致。

为什么需要这道检查：增量构建的 mergeAssets 曾经把一份**旧的** page-user.js
打进包里（源码已经删掉的「全部收藏」按钮在安装后仍然存在），而版本号、
dex、其它 js 都是新的 —— 只看版本号根本发现不了。

用法：python3 tools/verify-apk-web.py [apk] [--src app/src/main/assets]
不一致时以非零码退出。
"""
import hashlib
import os
import sys
import zipfile


def main(argv):
    apk = 'app/build/outputs/apk/release/app-release.apk'
    src = 'app/src/main/assets'
    rest = argv[1:]
    if rest and not rest[0].startswith('-'):
        apk = rest.pop(0)
    if rest and rest[0] == '--src':
        src = rest[1]

    z = zipfile.ZipFile(apk)
    checked = 0
    bad = []
    for name in z.namelist():
        if not name.startswith('assets/web/'):
            continue
        local = os.path.join(src, name[len('assets/'):])
        checked += 1
        if not os.path.exists(local):
            bad.append(('源码里没有这个文件', name))
            continue
        a = hashlib.sha256(z.read(name)).hexdigest()
        b = hashlib.sha256(open(local, 'rb').read()).hexdigest()
        if a != b:
            bad.append(('内容不一致（包内是旧版本？）', name))

    print('[包内前端] 核对 %d 个文件，%d 个有问题' % (checked, len(bad)))
    for why, name in bad:
        print('  - %s: %s' % (name, why))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
