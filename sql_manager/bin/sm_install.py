#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MySQL 官方二进制安装 worker（v1.1.0 单实例 + 面板接管）。

由面板主类 spawn：python3 bin/sm_install.py --job <任务目录>

安装目标（与面板硬编码路径一致）：
  basedir  /www/server/mysql
  datadir  /www/server/data
  socket   /tmp/mysql.sock
  port     3306
  配置     /etc/my.cnf（含 [mysqld]，面板 CheckMyCnf 检测到后不会覆盖）
  服务     /etc/init.d/mysqld + systemd mysqld.service
  标记     /www/server/mysql/version.pl
  凭据     面板库 config.mysql_root
"""

import os
import re
import sys
import json
import time
import shutil
import tarfile
import hashlib
import subprocess

HERE = os.path.dirname(os.path.abspath(os.path.realpath(__file__)))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)

import sm_core as core                    # noqa: E402


def log(msg):
    print('[%s] %s' % (time.strftime('%H:%M:%S'), msg), flush=True)


class Job(object):
    def __init__(self, jd):
        self.jd = jd
        self.meta = core.read_json(os.path.join(jd, 'job.json'), {}) or {}
        self.payload = self.meta.get('payload') or {}

    def state(self, **kw):
        st = core.read_json(os.path.join(self.jd, 'state.json'), {}) or {}
        st.update(kw)
        st['updated_at'] = int(time.time())
        core.write_json(os.path.join(self.jd, 'state.json'), st)

    def phase(self, phase, progress, message):
        log('%s（%d%%）%s' % (phase, progress, message))
        self.state(phase=phase, progress=progress, message=message)

    def done(self, message='完成', data=None):
        self.state(status='done', phase='done', progress=100, message=message,
                   ended_at=int(time.time()), result=data or {})

    def fail(self, message, phase='failed'):
        log('失败：' + message)
        self.state(status='failed', phase=phase, message=message,
                   error=message, ended_at=int(time.time()))


def run(cmd, timeout=600, env=None, cwd=None):
    log('$ ' + ' '.join(cmd))
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           env=env, cwd=cwd)
    except subprocess.TimeoutExpired:
        return 124, '', '超时'
    out = (p.stdout or '') + (p.stderr or '')
    if out.strip():
        for line in out.strip().splitlines()[-30:]:
            log('  | ' + line[:400])
    return p.returncode, p.stdout or '', p.stderr or ''


def download(url, target, job, base_pct=5, span_pct=45):
    os.makedirs(os.path.dirname(target), exist_ok=True)
    part = target + '.part'
    import urllib.request
    req = urllib.request.Request(url, headers={'User-Agent': 'sql_manager/1.0'})
    total = 0
    try:
        head = urllib.request.urlopen(urllib.request.Request(url, method='HEAD'), timeout=30)
        total = int(head.headers.get('Content-Length') or 0)
    except Exception:
        total = 0
    log('下载 %s（%.1f MB）' % (url, total / 1048576.0 if total else 0))
    done = 0
    started = time.time()
    with urllib.request.urlopen(req, timeout=120) as resp, open(part, 'wb') as f:
        last_report = 0
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            now = time.time()
            if now - last_report > 2:
                last_report = now
                pct = base_pct + (int(span_pct * done / total) if total else 0)
                speed = done / max(1.0, now - started) / 1048576.0
                job.phase('download', min(95, pct), '下载中 %.1f/%.1f MB（%.1f MB/s）' % (
                    done / 1048576.0, total / 1048576.0 if total else 0, speed))
    os.replace(part, target)
    return target


def fetch_text(url, timeout=30):
    import urllib.request
    req = urllib.request.Request(url, headers={'User-Agent': 'sql_manager/1.0'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode('utf-8', 'replace')


def verify_md5(path, url, job):
    actual = core.md5_file(path)
    official = ''
    if url:
        try:
            text = fetch_text(url + '.md5')
            official = (text.strip().split()[0] if text.strip() else '').lower()
        except Exception as e:
            log('拉取官方 md5 失败：%s' % e)
    if official:
        ok = (official == actual)
        log('MD5 校验：官方 %s / 本地 %s -> %s' % (official, actual, '一致' if ok else '不一致'))
        return ok, official, actual
    log('未能取得官方 md5，记录本地值 %s' % actual)
    return None, '', actual


def verify_gpg(path, url, job):
    if not core._has('gpg'):
        log('系统无 gpg，跳过签名校验')
        return None
    try:
        keyring = os.path.join(core.TMP_DIR, 'gnupg')
        os.makedirs(keyring, exist_ok=True)
        os.chmod(keyring, 0o700)
        env = dict(os.environ, GNUPGHOME=keyring)
        key_file = os.path.join(core.TMP_DIR, 'mysql-release-key.asc')
        if not os.path.isfile(key_file):
            with open(key_file, 'w') as f:
                f.write(fetch_text('https://repo.mysql.com/RPM-GPG-KEY-mysql-2023'))
        run(['gpg', '--batch', '--quiet', '--import', key_file], timeout=30, env=env)
        sig = path + '.asc'
        with open(sig, 'w') as f:
            f.write(fetch_text(url + '.asc'))
        code, out, err = run(['gpg', '--batch', '--verify', sig, path], timeout=60, env=env)
        text = (err or '') + (out or '')
        ok = 'Good signature' in text
        log('GPG 签名校验：%s' % ('通过' if ok else '未通过'))
        try:
            os.remove(sig)
        except OSError:
            pass
        return ok
    except Exception as e:
        log('GPG 校验异常（不影响安装）：%s' % e)
        return None


COMPAT_MAP = {
    'libaio.so.1': 'libaio.so.1t64',
    'libncurses.so.5': 'libncurses.so.6',
}
LIB_DIRS = ('/lib/x86_64-linux-gnu', '/usr/lib/x86_64-linux-gnu', '/lib64', '/usr/lib64',
            '/lib', '/usr/lib')


def find_lib(name):
    for folder in LIB_DIRS:
        path = os.path.join(folder, name)
        if os.path.isfile(path):
            return path
    return ''


def missing_libs(binary):
    code, out, err = run(['ldd', binary], timeout=60)
    text = (out or '') + (err or '')
    missing = []
    for line in text.splitlines():
        if 'not found' not in line:
            continue
        name = line.strip().split('=>')[0].strip()
        if name:
            missing.append(name)
    return missing


def ensure_compat_libs(binary, job=None):
    missing = missing_libs(binary)
    if not missing:
        log('动态库自检通过（ldd 无缺失）')
        return [], []
    log('检测到 %d 个缺失动态库：%s' % (len(missing), ', '.join(missing)))
    fixed, unresolved = [], []
    for lib in missing:
        target = COMPAT_MAP.get(lib)
        src = find_lib(target) if target else ''
        if not src:
            unresolved.append(lib)
            continue
        link = os.path.join(os.path.dirname(src), lib)
        try:
            if os.path.islink(link) or os.path.isfile(link):
                os.remove(link)
            os.symlink(target, link)
            run(['ldconfig'], timeout=60)
            fixed.append({'lib': lib, 'link': link, 'target': target})
            log('已补兼容软链 %s -> %s' % (link, target))
        except OSError as e:
            unresolved.append('%s（软链失败：%s）' % (lib, e))
    return fixed, unresolved


def ensure_mysql_user(job=None):
    code, out, _ = run(['id', '-u', core.MYSQL_USER], timeout=10)
    if code == 0 and out.strip().isdigit():
        log('系统用户 %s 已存在' % core.MYSQL_USER)
        return True
    code, out, err = run(['useradd', '-r', '-s', '/bin/false', '-M', '-d', '/www/server/mysql',
                          core.MYSQL_USER], timeout=30)
    if code != 0:
        log('创建 mysql 用户失败（可忽略）：%s' % err.strip()[:200])
        return False
    log('已创建系统用户 mysql')
    return True


def chown_tree(path, user, group=None):
    run(['chown', '-R', '%s:%s' % (user, group or user), path], timeout=300)


def profile_items(series, profile_id):
    folder = os.path.join(PLUGIN, 'data', 'cnf_profiles')
    data = core.read_json(os.path.join(folder, '%s.json' % profile_id), {})
    if not data:
        data = core.read_json(os.path.join(folder, 'general-8g.json'), {})
    items = dict(data.get('items') or {})
    for key, val in (data.get('series_items') or {}).items():
        if key == series:
            items.update(val or {})
    return items


PANEL_CNF_HEADER = [
    '# 由宝塔面板第三方插件「数据库管理器」生成 / 接管；面板 CheckMyCnf 检测到 [mysqld] 后不会覆盖。',
    '# 面板从本文件读取 socket 与 port 来连接数据库，改动前请确认与插件配置页一致。',
]


def write_cnf(payload, host):
    """写面板标准 /etc/my.cnf（首段必须是 [mysqld]）。"""
    basedir = core.MYSQL_ROOT
    datadir = core.DATADIR_ROOT
    series = payload.get('series') or core.series_of(payload.get('ver'))
    items = profile_items(series, payload.get('opt_profile') or 'general-8g')
    mem = host.get('mem_total') or 0
    bp = int(items.get('innodb_buffer_pool_size') or 0)
    if mem and bp and bp > mem * 0.6:
        items['innodb_buffer_pool_size'] = str(int(mem * 0.5))
    os.makedirs(datadir, exist_ok=True)
    lines = list(PANEL_CNF_HEADER) + [
        '[mysqld]',
        'basedir = %s' % basedir,
        'datadir = %s' % datadir,
        'socket = %s' % core.MYSQL_SOCKET,
        'pid-file = %s' % core.MYSQL_PID,
        'port = %d' % core.MYSQL_PORT,
        'user = %s' % core.MYSQL_USER,
        'log-error = %s' % os.path.join(datadir, 'error.log'),
        'log_error_verbosity = 2',
        'character-set-server = utf8mb4',
        'collation-server = utf8mb4_0900_ai_ci',
        'skip-name-resolve',
        'bind-address = 0.0.0.0',
        'max_allowed_packet = 256M',
        'slow_query_log = 1',
        'slow_query_log_file = %s' % os.path.join(datadir, 'slow.log'),
        'long_query_time = 1',
        'log_bin = %s' % os.path.join(datadir, 'mysql-bin'),
        'binlog_expire_logs_seconds = 604800',
        'mysqlx = 0',
    ]
    for key in ('port', 'datadir', 'basedir', 'socket', 'pid_file', 'user', 'log-error',
                'slow_query_log_file', 'character-set-server', 'collation-server',
                'log_bin', 'bind-address', 'skip-name-resolve'):
        items.pop(key, None)
    for key, value in items.items():
        if value in (None, ''):
            continue
        lines.append('%s = %s' % (key, value))
    lines += ['', '[client]', 'socket = %s' % core.MYSQL_SOCKET,
              'port = %d' % core.MYSQL_PORT, 'default-character-set = utf8mb4', '']
    path = core.MYSQL_CNF
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    os.chmod(path, 0o644)
    log('已写面板标准配置 %s（%d 行，首段 [mysqld]）' % (path, len(lines)))
    return path


def extract(archive, basedir, job):
    tmp = basedir + '.extract'
    if os.path.isdir(tmp):
        shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp, exist_ok=True)
    job.phase('extract', 56, '解压官方包')
    import lzma
    t0 = time.time()
    try:
        with tarfile.open(archive, 'r:xz') as tar:
            members = tar.getmembers()
            total = len(members)
            for idx, member in enumerate(members):
                tar.extract(member, tmp)
                if idx and idx % 200 == 0:
                    job.phase('extract', 56 + int(8 * idx / max(1, total)),
                              '解压 %d/%d' % (idx, total))
    except (tarfile.TarError, lzma.LZMAError, EOFError) as e:
        raise RuntimeError('解压失败（包可能损坏）：%s' % e)
    entries = [e for e in os.listdir(tmp) if os.path.isdir(os.path.join(tmp, e))]
    if not entries:
        raise RuntimeError('解压结果为空')
    src = os.path.join(tmp, entries[0])
    if not os.path.isfile(os.path.join(src, 'bin', 'mysqld')):
        raise RuntimeError('包结构异常：%s 下没有 bin/mysqld' % src)
    if os.path.isdir(basedir):
        shutil.rmtree(basedir, ignore_errors=True)
    shutil.move(src, basedir)
    shutil.rmtree(tmp, ignore_errors=True)
    log('解包完成 -> %s（%.1f 秒）' % (basedir, time.time() - t0))


def set_password(payload, password):
    """设置 root 密码并创建面板需要的 127.0.0.1 / ::1 / % 账号。"""
    import pymysql
    sock = core.MYSQL_SOCKET
    con = pymysql.connect(unix_socket=sock, user='root', password='', autocommit=True,
                          connect_timeout=15)
    try:
        with con.cursor() as cur:
            cur.execute('SELECT VERSION()')
            row = cur.fetchone()
            log('已连上实例，版本 %s' % (row[0] if row else '?'))
            if password:
                cur.execute("ALTER USER 'root'@'localhost' IDENTIFIED BY %s", (password,))
                log('已设置 root@localhost 密码（%d 位）' % len(password))
            for host in ('127.0.0.1', '::1', '%'):
                try:
                    cur.execute("CREATE USER IF NOT EXISTS 'root'@%s IDENTIFIED BY %s", (host, password))
                    cur.execute("ALTER USER 'root'@%s IDENTIFIED BY %s", (host, password))
                    cur.execute("GRANT ALL PRIVILEGES ON *.* TO 'root'@%s WITH GRANT OPTION", (host,))
                    log('已创建/更新 root@%s' % host)
                except Exception as e:
                    log('root@%s 处理失败（可忽略）：%s' % (host, str(e)[:120]))
            cur.execute('FLUSH PRIVILEGES')
    finally:
        con.close()
    import pymysql as _p
    con = _p.connect(unix_socket=sock, user='root', password=password, connect_timeout=10)
    try:
        with con.cursor() as cur:
            cur.execute('SELECT 1')
    finally:
        con.close()
    log('root 新凭据回连验证通过')


def integrate_panel(payload, password, job):
    """写面板约定：version.pl、init.d、config.mysql_root。"""
    ver = payload['ver']
    core.write_version_pl(ver)
    log('已写版本标记 %s -> %s' % (core.MYSQL_VERSION_PL, core.read_version_pl()))
    rec = core.version_record(core.load_registry(), ver)
    rec.update(payload)
    core.write_unit(rec)
    log('已写服务脚本 %s（+ systemd mysqld.service）' % core.INITD_MYSQLD)
    try:
        stored = core.set_panel_mysql_root(password)
        log('已写面板凭据 config.mysql_root（%d 位）' % len(stored or ''))
    except Exception as e:
        log('写面板凭据失败（可在插件「面板集成」里修复）：%s' % str(e)[:200])
    info = core.panel_recognized()
    log('面板集成自检：recognized=%s checks=%s' % (info.get('recognized'), info.get('checks')))
    return info


def main():
    if '--job' not in sys.argv:
        print('用法：sm_install.py --job <任务目录>')
        return 2
    jd = sys.argv[sys.argv.index('--job') + 1]
    job = Job(jd)
    payload = job.payload
    ver = payload.get('ver') or ''
    series = payload.get('series') or core.series_of(ver)
    if not ver:
        job.fail('任务缺少版本号')
        return 1
    core.ensure_dirs()
    host = core.host_info()
    log('开始安装 MySQL %s（面板标准路径，端口 %d，方式 %s）' % (
        ver, core.MYSQL_PORT, payload.get('method')))
    job.phase('prepare', 2, '准备安装环境')
    try:
        archive = payload.get('archive') or ''
        url = payload.get('url') or ''
        if not archive:
            if not url:
                raise RuntimeError('没有下载地址')
            name = os.path.basename(url.split('?')[0])
            archive = os.path.join(core.DOWNLOADS_DIR, name)
            if os.path.isfile(archive) and os.path.getsize(archive) > (10 << 20):
                log('复用已下载的 %s' % archive)
            else:
                download(url, archive, job)
        elif not os.path.isfile(archive):
            raise RuntimeError('本地安装包不存在：%s' % archive)
        job.phase('verify', 50, '校验安装包完整性')
        ok, official, actual = verify_md5(archive, url, job)
        if ok is False:
            raise RuntimeError('官方 MD5 校验失败（下载损坏或被篡改），已中止')
        gpg_ok = verify_gpg(archive, url, job) if url else None
        if os.path.isfile(core.mysqld_bin()):
            log('检测到已有 %s，跳过解压（断点重试）' % core.MYSQL_ROOT)
        else:
            job.phase('extract', 55, '解压安装包')
            extract(archive, core.MYSQL_ROOT, job)
        job.phase('config', 66, '生成面板标准配置 /etc/my.cnf')
        ensure_mysql_user(job)
        os.makedirs(core.DATADIR_ROOT, exist_ok=True)
        chown_tree(core.DATADIR_ROOT, core.MYSQL_USER)
        cnf = write_cnf(payload, host)
        mysqld = core.mysqld_bin()
        if not os.path.isfile(mysqld):
            raise RuntimeError('缺少 %s' % mysqld)
        compat_fixed, compat_missing = ensure_compat_libs(mysqld)
        if compat_missing:
            raise RuntimeError('系统缺少 MySQL 运行库：%s' % ', '.join(compat_missing))
        if os.path.isdir(os.path.join(core.DATADIR_ROOT, 'mysql')):
            log('数据目录已初始化（%s/mysql 存在），跳过 --initialize-insecure' % core.DATADIR_ROOT)
        else:
            job.phase('initialize', 70, '初始化数据目录 /www/server/data（--initialize-insecure）')
            code, out, err = run([mysqld, '--defaults-file=' + cnf, '--initialize-insecure',
                                  '--user=' + core.MYSQL_USER], timeout=900)
            if code != 0:
                raise RuntimeError('初始化失败：%s' % (err or out)[-500:])
        errlog = os.path.join(core.DATADIR_ROOT, 'mysql-error.log')
        if os.path.isfile(errlog):
            lines, _ = core.tail_lines(errlog, 4)
            for line in lines:
                log('  err| ' + line)
        job.phase('service', 82, '写 /etc/init.d/mysqld 并启动')
        rec = core.version_record(core.load_registry(), ver)
        rec.update(payload)
        core.write_unit(rec)
        core.write_version_pl(ver)
        code, out = core.service_start(rec)
        if code != 0 and not core.port_listening(core.MYSQL_PORT):
            raise RuntimeError('启动失败：%s' % (out or '')[-500:])
        deadline = time.time() + 120
        while time.time() < deadline:
            if os.path.exists(core.MYSQL_SOCKET) and core.port_listening(core.MYSQL_PORT):
                break
            time.sleep(1)
        if not os.path.exists(core.MYSQL_SOCKET):
            lines, _ = core.tail_lines(errlog, 20)
            raise RuntimeError('启动后 socket 未就绪：%s' % ' / '.join(lines[-4:])[:500])
        log('服务已启动，socket=%s port=%d' % (core.MYSQL_SOCKET, core.MYSQL_PORT))
        job.phase('secure', 90, '设置 root 密码并写入面板凭据')
        password = payload.get('root_password') or ''
        set_password(payload, password)
        job.phase('panel', 95, '写入面板约定文件（version.pl / init.d / config.mysql_root）')
        panel_info = integrate_panel(payload, password, job)
        job.phase('register', 98, '登记版本信息')
        manifest = {'ver': ver, 'series': series, 'method': 'binary',
                    'installed_at': int(time.time()), 'archive': archive,
                    'md5_official': official, 'md5_actual': actual,
                    'md5_match': bool(ok), 'gpg_verified': gpg_ok,
                    'compat_libs': compat_fixed,
                    'port': core.MYSQL_PORT, 'basedir': core.MYSQL_ROOT,
                    'datadir': core.DATADIR_ROOT, 'cnf': cnf,
                    'socket': core.MYSQL_SOCKET, 'host': host,
                    'panel': panel_info, 'source_url': url,
                    'size': os.path.getsize(archive) if os.path.isfile(archive) else 0}
        os.makedirs(os.path.join(core.BUILD_DIR, ver), exist_ok=True)
        core.write_json(os.path.join(core.BUILD_DIR, ver, 'manifest.json'), manifest, 0o644)

        def _register(r):
            rec2 = (r.setdefault('versions', {})).get(ver) or {}
            rec2.update({'origin': 'binary', 'installed_at': int(time.time()),
                         'method': 'binary', 'md5': actual,
                         'gpg': manifest.get('gpg_verified'),
                         'archive': os.path.basename(archive),
                         'panel_recognized': bool(panel_info.get('recognized'))})
            r['versions'] = {ver: rec2}
            r['ports'] = {str(core.MYSQL_PORT): ver}
            r['default'] = ver
            r['schema'] = 2
            return True
        core.update_registry(_register)
        core.audit('install_done', {'ver': ver, 'method': 'binary',
                                    'md5_match': manifest.get('md5_match'),
                                    'gpg': manifest.get('gpg_verified'),
                                    'panel_recognized': panel_info.get('recognized')})
        job.done('MySQL %s 安装完成（面板标准路径，端口 %d，面板识别=%s）' % (
            ver, core.MYSQL_PORT, panel_info.get('recognized')), manifest)
        return 0
    except Exception as e:
        message = str(e)
        job.fail(message)
        try:
            def _mark(r):
                rec = (r.get('versions') or {}).get(ver) or {}
                if rec.get('origin') in ('binary', 'source'):
                    return False
                rec['origin'] = 'failed'
                rec['error'] = message[:400]
                r.setdefault('versions', {})[ver] = rec
                return True
            core.update_registry(_mark)
        except Exception:
            pass
        return 1


if __name__ == '__main__':
    sys.exit(main())