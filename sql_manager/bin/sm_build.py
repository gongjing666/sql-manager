#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MySQL 源码构建 worker：装依赖 -> 下载源码 -> cmake -> make -> 安装 -> 初始化 -> 启动。

与 sm_install.py 共享配置生成、初始化、设密等步骤（import sm_install）。
"""

import os
import re
import sys
import json
import time
import shutil
import subprocess

HERE = os.path.dirname(os.path.abspath(os.path.realpath(__file__)))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)
sys.path.insert(0, HERE)

import sm_core as core                    # noqa: E402
import sm_install as inst                 # noqa: E402
from sm_install import log, run, download, ensure_mysql_user, write_cnf, chown_tree  # noqa: E402


def state(jd, **kw):
    path = os.path.join(jd, 'state.json')
    st = core.read_json(path, {}) or {}
    st.update(kw)
    st['updated_at'] = int(time.time())
    core.write_json(path, st)


def phase(jd, name, progress, message):
    log('%s（%d%%）%s' % (name, progress, message))
    state(jd, phase=name, progress=progress, message=message)


def install_deps(series, jd):
    deps = core.load_data('build_deps.json', {}) or {}
    fam = core.distro().get('family') or ''
    src = (deps.get('source') or {}).get(fam) or {}
    packs = list(src.get('packages') or [])
    if not packs:
        raise RuntimeError('当前发行版（%s）没有构建依赖矩阵' % fam)
    installed = set()
    if fam == 'apt':
        code, out, _ = run(['dpkg-query', '-W', '-f=${Package}\n'], timeout=60)
        installed = {n.strip().split(':')[0] for n in out.splitlines() if n.strip()}
    else:
        code, out, _ = run(['rpm', '-qa', '--qf', '%{NAME}\n'], timeout=60)
        installed = {n.strip() for n in out.splitlines() if n.strip()}
    missing = []
    for spec in packs:
        if spec.startswith('#'):
            if not core._has(spec[1:]):
                missing.append(spec[1:])
            continue
        if any(c in installed for c in spec.split('|')):
            continue
        missing.append(spec.split('|')[0])
    if not missing:
        log('构建依赖已齐全')
        return []
    phase(jd, 'deps', 12, '安装 %d 个构建依赖' % len(missing))
    if fam == 'apt':
        run(['apt-get', 'update', '-qq'], timeout=600)
        code, out, err = run(['apt-get', 'install', '-y', '--no-install-recommends'] + missing,
                             timeout=1800)
    else:
        for repo in (src.get('enable_repos') or []):
            for cand in repo.split('|'):
                run(['dnf', 'config-manager', '--set-enabled', cand], timeout=120)
        for repo in (src.get('optional_repos') or []):
            run(['dnf', 'install', '-y', 'epel-release'], timeout=300)
        run(['dnf', 'install', '-y'] + missing, timeout=1800)
    failed = [m for m in missing if not _pkg_present(m, fam)]
    if failed:
        raise RuntimeError('以下构建依赖安装失败：%s' % ' '.join(failed[:10]))
    return missing


def _pkg_present(pkg, fam):
    if fam == 'apt':
        code, out, _ = run(['dpkg-query', '-W', '-f=${Status}', pkg], timeout=20)
        return code == 0 and 'installed' in out
    code, out, _ = run(['rpm', '-q', pkg], timeout=20)
    return code == 0


def cmake_args(payload, build_dir, series):
    deps = core.load_data('build_deps.json', {}) or {}
    args_map = deps.get('cmake_args') or {}
    args = [a.replace('{basedir}', payload['basedir']).replace('{datadir}', payload['datadir'])
            for a in (args_map.get('common') or [])]
    args += [a.replace('{basedir}', payload['basedir']).replace('{datadir}', payload['datadir'])
             .replace('{build}', build_dir)
             for a in (args_map.get(series) or [])]
    extra = str(payload.get('cmake_extra') or '').strip()
    if extra:
        for token in extra.split():
            if re.match(r'^-D[A-Za-z0-9_]+=.+$', token):
                args.append(token)
    return args


def main():
    if '--job' not in sys.argv:
        print('用法：sm_build.py --job <任务目录>')
        return 2
    jd = sys.argv[sys.argv.index('--job') + 1]
    meta = core.read_json(os.path.join(jd, 'job.json'), {}) or {}
    payload = meta.get('payload') or {}
    ver = payload.get('ver') or ''
    series = payload.get('series') or core.series_of(ver)
    core.ensure_dirs()
    host = core.host_info()
    started = time.time()
    try:
        phase(jd, 'deps', 2, '检查构建依赖')
        installed = install_deps(series, jd)
        source = payload.get('archive') or ''
        if not source:
            url = ('https://cdn.mysql.com/Downloads/MySQL-%s/mysql-%s.tar.gz' % (series, ver))
            source = os.path.join(core.DOWNLOADS_DIR, 'mysql-%s.tar.gz' % ver)
            if os.path.isfile(source) and os.path.getsize(source) > (10 << 20):
                log('复用已下载源码包 %s' % source)
            else:
                phase(jd, 'download', 15, '下载源码包（约 480MB）')
                download(url, source, type('J', (), {'phase': lambda self, p, pr, m: phase(jd, p, 15 + int(pr * 0.25), m)})())
        build_dir = os.path.join(core.BUILD_DIR, ver, 'src')
        if os.path.isdir(build_dir):
            shutil.rmtree(build_dir, ignore_errors=True)
        os.makedirs(build_dir, exist_ok=True)
        phase(jd, 'extract', 42, '解压源码')
        code, out, err = run(['tar', '-xzf', source, '-C', build_dir, '--strip-components=1'],
                             timeout=1800)
        if code != 0:
            raise RuntimeError('解压源码失败：%s' % (err or out)[-400:])
        if not os.path.isfile(os.path.join(build_dir, 'CMakeLists.txt')):
            raise RuntimeError('源码包结构异常（缺少 CMakeLists.txt）')
        bdir = os.path.join(build_dir, 'build')
        os.makedirs(bdir, exist_ok=True)
        args = cmake_args(payload, build_dir, series)
        phase(jd, 'configure', 48, 'cmake 配置（%d 个参数）' % len(args))
        code, out, err = run(['cmake', build_dir] + args, timeout=1800, cwd=bdir)
        if code != 0:
            raise RuntimeError('cmake 配置失败：%s' % (err or out)[-800:])
        jobs = max(4, min(16, (host.get('cpu') or 8)))
        phase(jd, 'compile', 55, '编译中（make -j%d，预计 20~40 分钟）' % jobs)
        log_path = os.path.join(jd, 'task.log')
        proc = subprocess.Popen(['make', '-j%d' % jobs], cwd=bdir,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        last_report = time.time()
        lines = 0
        while True:
            line = proc.stdout.readline()
            if not line:
                break
            lines += 1
            print(line.rstrip()[:400], flush=True)
            if time.time() - last_report > 15:
                pct = min(88, 55 + int(lines / 40))
                state(jd, phase='compile', progress=pct,
                      message='编译中（已输出 %d 行）' % lines)
                last_report = time.time()
        proc.wait()
        if proc.returncode != 0:
            raise RuntimeError('编译失败（make 退出码 %d），见任务日志尾部' % proc.returncode)
        phase(jd, 'install', 88, 'make install 到 %s' % payload['basedir'])
        code, out, err = run(['make', 'install'], timeout=1800, cwd=bdir)
        if code != 0:
            raise RuntimeError('make install 失败：%s' % (err or out)[-600:])
        phase(jd, 'init', 90, '初始化数据目录')
        ensure_mysql_user(jd)
        for d in (payload['basedir'], payload['datadir'], os.path.dirname(payload['socket'])):
            os.makedirs(d, exist_ok=True)
        chown_tree(payload['datadir'], core.MYSQL_USER)
        chown_tree(os.path.dirname(payload['socket']), core.MYSQL_USER)
        cnf = write_cnf(payload, host)
        mysqld = os.path.join(payload['basedir'], 'bin', 'mysqld')
        fixed, missing = inst.ensure_compat_libs(mysqld, jd)
        if missing:
            raise RuntimeError('系统缺少运行库：%s' % ', '.join(missing))
        code, out, err = run([mysqld, '--defaults-file=' + cnf, '--initialize-insecure',
                              '--user=' + core.MYSQL_USER], timeout=1200)
        if code != 0:
            raise RuntimeError('初始化失败：%s' % (err or out)[-500:])
        rec = core.version_record(core.load_registry(), ver)
        rec.update(payload)
        core.write_unit(rec)
        code, out = core.service_start(rec)
        if code != 0:
            raise RuntimeError('启动失败：%s' % (out or '')[-400:])
        deadline = time.time() + 180
        while time.time() < deadline:
            if os.path.exists(payload['socket']):
                break
            time.sleep(1)
        phase(jd, 'secure', 94, '设置 root 密码')
        password = payload.get('root_password') or ''
        inst.set_password(payload, password)
        phase(jd, 'panel', 96, '写入面板约定文件（version.pl / init.d / config.mysql_root）')
        panel_info = inst.integrate_panel(payload, password, jd)
        manifest = {'ver': ver, 'series': series, 'method': 'source',
                    'installed_at': int(time.time()),
                    'duration_s': int(time.time() - started),
                    'cmake_args': args, 'jobs': jobs,
                    'deps_installed': installed, 'compat_libs': fixed,
                    'compiler': (core.run_cmd(['gcc', '--version'], timeout=10)[1] or '').splitlines()[:1],
                    'source_archive': source, 'port': core.MYSQL_PORT,
                    'basedir': core.MYSQL_ROOT, 'datadir': core.DATADIR_ROOT,
                    'cnf': core.MYSQL_CNF, 'socket': core.MYSQL_SOCKET,
                    'panel': panel_info}
        os.makedirs(os.path.join(core.BUILD_DIR, ver), exist_ok=True)
        core.write_json(os.path.join(core.BUILD_DIR, ver, 'manifest.json'), manifest, 0o644)

        def _register(r):
            rec2 = (r.setdefault('versions', {})).get(ver) or {}
            rec2.update({'origin': 'source', 'method': 'source',
                         'installed_at': int(time.time()),
                         'build_duration_s': manifest['duration_s'],
                         'panel_recognized': bool(panel_info.get('recognized'))})
            r['versions'] = {ver: rec2}
            r['ports'] = {str(core.MYSQL_PORT): ver}
            r['default'] = ver
            r['schema'] = 2
            return True
        core.update_registry(_register)
        core.audit('build_done', {'ver': ver, 'duration': manifest['duration_s']})
        state(jd, status='done', phase='done', progress=100,
              message='源码构建完成（%d 分钟，面板识别=%s）' % (
                  manifest['duration_s'] // 60, panel_info.get('recognized')),
              ended_at=int(time.time()), result=manifest)
        return 0
    except Exception as e:
        log('失败：%s' % e)
        state(jd, status='failed', phase='failed', message=str(e), error=str(e),
              ended_at=int(time.time()))
        return 1


if __name__ == '__main__':
    sys.exit(main())