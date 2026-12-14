#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""刷新 MySQL 各版本线的官方最新补丁（cdn.mysql.com 的 .md5 + HEAD 体积）。

输出两个文件：
  db/releases_cache.json   全部探测到的补丁（按版本线分组，供 releases() 合并）
  db/releases_latest.json  每条版本线的最新补丁（供安装页自动展示「官方最新」）

探测策略：从内置数据的已知最新版本向上试（最多 +2 个补丁号、每档试 .1/.2 热修复号），
第一个存在的即官方最新；再向下补几个历史补丁。
"""

import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(os.path.realpath(__file__)))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)

import sm_core as core                    # noqa: E402

UA = {'User-Agent': 'sql_manager/1.0 (+https://github.com/gongjing666/sql-manager)'}
DOWNLOADS_TMPL = 'https://cdn.mysql.com/Downloads/MySQL-{series}/{file}'
ARCHIVES_TMPL = 'https://cdn.mysql.com/archives/mysql-{series}/{file}'


def log(msg):
    print('[%s] %s' % (time.strftime('%H:%M:%S'), msg), flush=True)


def state(jd, **kw):
    if not jd:
        return
    path = os.path.join(jd, 'state.json')
    st = core.read_json(path, {}) or {}
    st.update(kw)
    st['updated_at'] = int(time.time())
    core.write_json(path, st)


def http(url, method='GET', timeout=20):
    import urllib.request
    req = urllib.request.Request(url, headers=UA, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = b'' if method == 'HEAD' else resp.read()
        return resp.status, body, dict(resp.headers)


def tarball_name(series, patch):
    meta = core.load_data('release_series.json', {}) or {}
    tb = meta.get('tarball') or {}
    glibc = (tb.get('glibc') or {}).get(series) or '2.28'
    return (tb.get('file_template') or 'mysql-{patch}-linux-glibc{glibc}-x86_64.tar.xz') \
        .replace('{patch}', patch).replace('{glibc}', glibc).replace('{suffix}', '')


def candidate_urls(series, patch):
    name = tarball_name(series, patch)
    return [DOWNLOADS_TMPL.replace('{series}', series).replace('{file}', name),
            ARCHIVES_TMPL.replace('{series}', series).replace('{file}', name)]


def probe(series, patch, deep=True):
    '''探测一个补丁是否存在；deep=True 时补取体积与 minimal。'''
    for url in candidate_urls(series, patch):
        try:
            status, body, _ = http(url + '.md5', timeout=15)
            if status != 200 or not body:
                continue
            md5 = body.decode('utf-8', 'replace').strip().split()[0]
            item = {'series': series, 'patch': patch, 'date': '', 'url': url,
                    'md5': md5, 'size': 0, 'minimal': None,
                    'lts': series in ('8.0', '8.4', '9.7'), 'verified': True}
            if deep:
                try:
                    _, _, headers = http(url, method='HEAD', timeout=15)
                    item['size'] = int(headers.get('Content-Length') or 0)
                    lm = headers.get('Last-Modified') or ''
                    if lm:
                        try:
                            item['date'] = time.strftime('%Y-%m-%d', time.strptime(lm[5:16], '%d %b %Y'))
                        except Exception:
                            item['date'] = ''
                except Exception:
                    pass
                mini_url = url.replace('.tar.xz', '-minimal.tar.xz')
                try:
                    st2, body2, _ = http(mini_url + '.md5', timeout=15)
                    if st2 == 200 and body2:
                        _, _, h2 = http(mini_url, method='HEAD', timeout=15)
                        item['minimal'] = {'url': mini_url,
                                           'md5': body2.decode().strip().split()[0],
                                           'size': int(h2.get('Content-Length') or 0)}
                except Exception:
                    item['minimal'] = None
            return item
        except Exception:
            continue
    return None


def candidates_up(latest):
    '''从已知最新向上试：+2/+1/0 补丁号，每档先试 .2/.1 热修复号。'''
    parts = [int(x) for x in str(latest).split('.') if str(x).isdigit()]
    while len(parts) < 3:
        parts.append(0)
    major, minor, patch = parts[0], parts[1], parts[2]
    out = []
    for k in (2, 1, 0):
        base = patch + k
        for rev in (2, 1):
            out.append('%d.%d.%d.%d' % (major, minor, base, rev))
        out.append('%d.%d.%d' % (major, minor, base))
    seen = []
    for item in out:
        if item not in seen:
            seen.append(item)
    return seen


def discover(series, latest, jd=None):
    '''向上探测官方最新；返回 (最新 item, 探测过的补丁列表)。'''
    hits = []
    best = None
    for cand in candidates_up(latest):
        item = probe(series, cand, deep=False)
        if item:
            hits.append(cand)
            if best is None:
                best = item
                log('  %s 线最新：%s（继续核对更高版本）' % (series, cand))
        else:
            log('  %s 不存在' % cand)
    if best is None:
        return None, []
    # 命中后补全体积/日期/minimal
    best = probe(series, best['patch'], deep=True) or best
    log('%s 线官方最新：%s（%.1f MB）' % (series, best['patch'], (best.get('size') or 0) / 1048576.0))
    return best, hits


def history(series, latest, limit=4):
    '''向下补历史补丁（最多 limit 个）。'''
    parts = [int(x) for x in str(latest).split('.') if str(x).isdigit()]
    out = []
    for n in range(parts[2] - 1, max(-1, parts[2] - 1 - limit), -1):
        patch = '%d.%d.%d' % (parts[0], parts[1], n)
        item = probe(series, patch, deep=True)
        if item:
            out.append(item)
    return out


def main():
    jd = None
    if '--job' in sys.argv:
        jd = sys.argv[sys.argv.index('--job') + 1]
    core.ensure_dirs()
    meta = core.load_data('release_series.json', {}) or {}
    items = meta.get('items') or []
    patches = []
    latest_map = {}
    total = max(1, len(items))
    for idx, item in enumerate(items):
        series = item.get('series')
        known = item.get('latest_binary') or item.get('latest') or ''
        state(jd, phase='probe', progress=int(5 + 85 * idx / total),
              message='探测 %s 线（基准 %s）' % (series, known))
        log('探测版本线 %s，基准 %s' % (series, known))
        try:
            best, _hits = discover(series, known, jd)
            if best:
                latest_map[series] = {'patch': best['patch'], 'size': best.get('size') or 0,
                                      'md5': best.get('md5') or '', 'url': best.get('url') or '',
                                      'date': best.get('date') or '',
                                      'minimal': best.get('minimal')}
                patches.append(best)
                patches.extend(history(series, best['patch']))
            else:
                log('%s 线未探测到可用补丁' % series)
        except Exception as e:
            log('版本线 %s 探测失败：%s' % (series, e))
    now = int(time.time())
    core.write_json(os.path.join(core.DB_DIR, 'releases_cache.json'),
                    {'schema': 2, 'fetched_at': now,
                     'source': 'cdn.mysql.com 官方 .md5 + HEAD（插件自动刷新）',
                     'note': 'patches 的 md5/size 为官方 .md5 与 HEAD 实测值',
                     'patches': patches}, 0o644)
    core.write_json(os.path.join(core.DB_DIR, 'releases_latest.json'),
                    {'schema': 1, 'checked_at': now,
                     'source': 'cdn.mysql.com 官方 .md5 + HEAD',
                     'latest': latest_map}, 0o644)
    log('刷新完成：%d 个补丁，%d 条版本线' % (len(patches), len(latest_map)))
    state(jd, status='done', phase='done', progress=100,
          message='刷新完成：%d 个补丁' % len(patches), ended_at=now,
          result={'patches': len(patches), 'latest': latest_map})
    return 0


if __name__ == '__main__':
    sys.exit(main())
