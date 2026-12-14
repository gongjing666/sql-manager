#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""刷新 MySQL 各版本线的可用补丁（官方 .md5 与 HEAD 体积），写入 /www/server/sql_manager/db/releases_cache.json。"""

import os
import sys
import json
import time
import subprocess

HERE = os.path.dirname(os.path.abspath(os.path.realpath(__file__)))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)

import sm_core as core                    # noqa: E402

UA = {'User-Agent': 'sql_manager/1.0 (+https://github.com/gongjing666/sql-manager)'}


def log(msg):
    print('[%s] %s' % (time.strftime('%H:%M:%S'), msg), flush=True)


def state(jd, **kw):
    path = os.path.join(jd, 'state.json')
    st = core.read_json(path, {}) or {}
    st.update(kw)
    st['updated_at'] = int(time.time())
    core.write_json(path, st)


def tarball(series, patch, kind='full'):
    meta = core.load_data('release_series.json', {}) or {}
    tb = meta.get('tarball') or {}
    glibc = (tb.get('glibc') or {}).get(series) or '2.28'
    suffix = (tb.get('suffix') or {}).get(kind, '')
    name = (tb.get('file_template') or 'mysql-{patch}-linux-glibc{glibc}-x86_64{suffix}.tar.xz') \
        .replace('{patch}', patch).replace('{glibc}', glibc).replace('{suffix}', suffix)
    return ((tb.get('url_template') or 'https://cdn.mysql.com/archives/mysql-{series}/{file}')
            .replace('{series}', series).replace('{file}', name))


def http(url, method='GET', timeout=20):
    import urllib.request
    req = urllib.request.Request(url, headers=UA, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = b'' if method == 'HEAD' else resp.read()
        return resp.status, body, dict(resp.headers)


DOWNLOADS_TMPL = 'https://cdn.mysql.com/Downloads/MySQL-{series}/{file}'


def probe_one(series, patch):
    """探测单个补丁：先 archives，再 Downloads（个别补丁只在后者）。"""
    meta = core.load_data('release_series.json', {}) or {}
    tb = meta.get('tarball') or {}
    glibc = (tb.get('glibc') or {}).get(series) or '2.28'
    name = (tb.get('file_template') or 'mysql-{patch}-linux-glibc{glibc}-x86_64{suffix}.tar.xz') \
        .replace('{patch}', patch).replace('{glibc}', glibc).replace('{suffix}', '')
    urls = [tarball(series, patch, 'full'),
            DOWNLOADS_TMPL.replace('{series}', series).replace('{file}', name)]
    for url in urls:
        try:
            status, body, _ = http(url + '.md5')
            if status != 200 or not body:
                continue
            md5 = body.decode('utf-8', 'replace').strip().split()[0]
            size = 0
            try:
                _, _, headers = http(url, method='HEAD')
                size = int(headers.get('Content-Length') or 0)
            except Exception:
                pass
            mini = None
            mini_name = name.replace('.tar.xz', '-minimal.tar.xz')
            mini_url = url.replace(name, mini_name)
            try:
                st2, body2, _ = http(mini_url + '.md5')
                if st2 == 200 and body2:
                    _, _, h2 = http(mini_url, method='HEAD')
                    mini = {'url': mini_url, 'md5': body2.decode().strip().split()[0],
                            'size': int(h2.get('Content-Length') or 0)}
            except Exception:
                mini = None
            return {'series': series, 'patch': patch, 'date': '',
                    'url': url, 'md5': md5, 'size': size, 'minimal': mini,
                    'lts': series in ('8.0', '8.4', '9.7'), 'verified': True}
        except Exception:
            continue
    return None


def probe_series(series, latest_binary, max_back=12):
    '''从已知最新补丁向下探测，直到连续 3 次 404。'''
    parts = latest_binary.split('.')
    if len(parts) != 3:
        return []
    minor_end = int(parts[2])
    found = []
    misses = 0
    for n in range(minor_end, max(-1, minor_end - max_back) - 1, -1):
        patch = '%s.%s.%d' % (parts[0], parts[1], n)
        item = probe_one(series, patch)
        if not item:
            misses += 1
            log('探测 %s 无结果（连续 %d 次）' % (patch, misses))
            if misses >= 3:
                break
            continue
        misses = 0
        found.append(item)
        log('发现 %s（%.1f MB，md5 %s…）' % (patch, (item.get('size') or 0) / 1048576.0,
                                              (item.get('md5') or '')[:8]))
    return found


def main():
    jd = None
    if '--job' in sys.argv:
        jd = sys.argv[sys.argv.index('--job') + 1]
    core.ensure_dirs()
    meta = core.load_data('release_series.json', {}) or {}
    items = meta.get('items') or []
    patches = []
    total = len(items)
    for idx, item in enumerate(items):
        series = item.get('series')
        latest = item.get('latest_binary') or item.get('latest') or ''
        if jd:
            state(jd, phase='probe', progress=int(5 + 85 * idx / max(1, total)),
                  message='探测 %s 系列（%s）' % (series, latest))
        log('探测版本线 %s，基准 %s' % (series, latest))
        try:
            patches.extend(probe_series(series, latest))
        except Exception as e:
            log('版本线 %s 探测失败：%s' % (series, e))
    cache = {'schema': 2, 'fetched_at': int(time.time()),
             'source': 'cdn.mysql.com 官方 .md5 + HEAD Content-Length（插件自动刷新）',
             'note': 'patches 里的 md5/size 为官方 .md5 与 HEAD 实测值',
             'patches': patches}
    core.write_json(os.path.join(core.DB_DIR, 'releases_cache.json'), cache, 0o644)
    log('已写入缓存，共 %d 个补丁' % len(patches))
    if jd:
        state(jd, status='done', phase='done', progress=100,
              message='刷新完成：%d 个补丁' % len(patches), ended_at=int(time.time()),
              result={'patches': len(patches)})
    return 0


if __name__ == '__main__':
    sys.exit(main())