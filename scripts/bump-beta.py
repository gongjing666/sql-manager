#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""递增 info.json 版本号（beta 或正式版）。

  python3 scripts/bump-beta.py          # 1.0.0 -> 1.0.1-beta.1；1.0.1-beta.2 -> 1.0.1-beta.3
  python3 scripts/bump-beta.py --release  # 1.0.1-beta.3 -> 1.0.1（去掉 beta 后缀）
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INFO = os.path.join(ROOT, 'sql_manager', 'info.json')


def main():
    release = '--release' in sys.argv
    with open(INFO, encoding='utf-8') as f:
        info = json.load(f)
    cur = str(info.get('versions') or '1.0.0').strip()
    base = re.match(r'^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$', cur)
    if not base:
        print('版本号格式不认识：%s' % cur, file=sys.stderr)
        return 2
    major, minor, patch, beta = base.groups()
    if release:
        new = '%s.%s.%s' % (major, minor, patch)
    elif beta:
        new = '%s.%s.%s-beta.%d' % (major, minor, patch, int(beta) + 1)
    else:
        new = '%s.%s.%d-beta.1' % (major, minor, int(patch) + 1)
    info['versions'] = new
    with open(INFO, 'w', encoding='utf-8') as f:
        json.dump(info, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('%s -> %s' % (cur, new))
    return 0


if __name__ == '__main__':
    sys.exit(main())
