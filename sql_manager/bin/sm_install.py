#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MySQL 官方二进制安装 worker。

由面板主类 spawn：python3 bin/sm_install.py --job <任务目录>
全程独立进程运行，唯一输出是任务目录下的 state.json 与 task.log。

步骤：下载 -> 官方 MD5 校验 -> GPG 签名校验 -> 解包 -> 建 mysql 用户 -> 写 my.cnf
      -> 初始化数据目录 -> 启动 -> 设置 root 密码 -> 登记注册表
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
        for line in out.strip().splitlines()[-40:]:
            log('  | ' + line[:400])
    return p.returncode, p.stdout or '', p.stderr or ''


def download(url, target, job, base_pct=5, span_pct=45):
    '''带进度下载，支持断点续传（.part）。'''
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
        chunk_size = 1 << 20
        last_report = 0
        while True:
            chunk = resp.read(chunk_size)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            now = time.time()
            if now - last_report > 2:
                last_report = now
                pct = base_pct
                if total:
                    pct = base_pct + int(span_pct * done / total)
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
    '''拉官方 .md5 比对。返回 (ok, official, actual)。'''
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
    '''尽力而为的分离签名校验：拿 MySQL Release 公钥校验 .asc。'''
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
    # Debian 13 (trixie) 的 64 位 time_t 迁移把 libaio1 改成 libaio1t64，
    # 但 MySQL 官方二进制仍链接 libaio.so.1，需要补一个兼容软链（ABI 未变）。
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


def ensure_compat_libs(binary, job):
    '''检查动态库，按 COMPAT_MAP 补兼容软链。返回 (fixed, unresolved)。'''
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
        link = ''
        for folder in LIB_DIRS:
            if os.path.isdir(folder) and os.path.isfile(os.path.join(folder, target)):
                link = os.path.join(folder, lib)
                break
        if not link:
            unresolved.append(lib)
            continue
        try:
            if os.path.islink(link) or os.path.isfile(link):
                os.remove(link)
            os.symlink(target, link)
            run(['ldconfig'], timeout=60)
            fixed.append({'lib': lib, 'link': link, 'target': target})
            log('已补兼容软链 %s -> %s' % (link, target))
        except OSError as e:
            unresolved.append('%s（软链失败：%s）' % (lib, e))
    if unresolved:
        log('仍缺失：%s' % ', '.join(unresolved))
    return fixed, unresolved

def ensure_mysql_user(job):
    code, out, _ = run(['id', '-u', core.MYSQL_USER], timeout=10)
    if code == 0 and out.strip().isdigit():
        log('系统用户 %s 已存在' % core.MYSQL_USER)
        return True
    code, out, err = run(['useradd', '-r', '-s', '/bin/false', '-M', '-d', core.MYSQL_ROOT,
                          core.MYSQL_USER], timeout=30)
    if code != 0:
        log('创建 mysql 用户失败（可忽略，后面会尝试用 root 运行）：%s' % err.strip()[:200])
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


def write_cnf(payload, host):
    basedir = payload['basedir']
    datadir = payload['datadir']
    series = payload.get('series') or core.series_of(payload['ver'])
    items = profile_items(series, payload.get('opt_profile') or 'general-8g')
    mem = host.get('mem_total') or 0
    bp = int(items.get('innodb_buffer_pool_size') or 0)
    if mem and bp and bp > mem * 0.6:
        items['innodb_buffer_pool_size'] = str(int(mem * 0.5))
    lines = [
        '# generated by sql_manager on %s' % time.strftime('%Y-%m-%d %H:%M:%S'),
        '# 由插件「数据库管理器」生成，可在插件配置页编辑；手改后请保持格式。',
        '[mysqld]',
        'basedir = %s' % basedir,
        'datadir = %s' % datadir,
        'socket = %s' % payload['socket'],
        'pid-file = %s' % payload['pid_file'],
        'port = %s' % payload['port'],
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
        'log_bin = %s' % os.path.join(datadir, 'binlog'),
        'binlog_expire_logs_seconds = 604800',
        'mysqlx = 0',
    ]
    if not os.path.isdir(os.path.join(basedir, 'lib', 'plugin')):
        pass
    for key in ('port', 'datadir', 'basedir', 'socket', 'pid_file', 'user', 'log-error',
                'slow_query_log_file', 'character-set-server', 'collation-server'):
        items.pop(key, None)
    reserved = ('log_bin', 'bind-address', 'skip-name-resolve')
    for key, value in items.items():
        if key in reserved or value in (None, ''):
            continue
        lines.append('%s = %s' % (key, value))
    lines += ['', '[client]', 'socket = %s' % payload['socket'], 'port = %s' % payload['port'],
              'default-character-set = utf8mb4', '']
    path = payload['cnf']
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    os.chmod(path, 0o640)
    # mysqld 以 mysql 用户运行，必须让 mysql 能读到配置文件
    import pwd
    try:
        info = pwd.getpwnam(core.MYSQL_USER)
        os.chown(path, info.pw_uid, info.pw_gid)
    except (KeyError, OSError) as e:
        log('无法把配置文件属主改为 %s：%s（改为 644 兜底）' % (core.MYSQL_USER, e))
        try:
            os.chmod(path, 0o644)
        except OSError:
            pass
    log('已写配置文件 %s（%d 行）' % (path, len(lines)))
    return path


def extract(archive, basedir, job):
    tmp = basedir + '.extract'
    if os.path.isdir(tmp):
        shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp, exist_ok=True)
    job.phase('extract', 56, '解压官方包到 %s' % tmp)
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
    log('开始安装 MySQL %s（端口 %s，方式 %s）' % (ver, payload.get('port'), payload.get('method')))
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
        else:
            if not os.path.isfile(archive):
                raise RuntimeError('本地安装包不存在：%s' % archive)
            log('使用本地安装包 %s' % archive)
        job.phase('verify', 50, '校验安装包完整性')
        ok, official, actual = verify_md5(archive, url, job)
        if ok is False:
            raise RuntimeError('官方 MD5 校验失败（下载损坏或被篡改），已中止')
        gpg_ok = verify_gpg(archive, url, job) if url else None
        if os.path.isfile(os.path.join(payload['basedir'], 'bin', 'mysqld')):
            log('检测到已解包目录 %s，跳过解压（重试）' % payload['basedir'])
        else:
            job.phase('extract', 55, '解压安装包')
            extract(archive, payload['basedir'], job)
        job.phase('config', 66, '生成配置文件')
        ensure_mysql_user(job)
        os.makedirs(payload['datadir'], exist_ok=True)
        for d in (payload['basedir'], payload['datadir'], os.path.dirname(payload['socket'])):
            os.makedirs(d, exist_ok=True)
        chown_tree(payload['datadir'], core.MYSQL_USER)
        chown_tree(os.path.dirname(payload['socket']), core.MYSQL_USER)
        cnf = write_cnf(payload, host)
        mysqld = os.path.join(payload['basedir'], 'bin', 'mysqld')
        if not os.path.isfile(mysqld):
            raise RuntimeError('缺少 %s' % mysqld)
        compat_fixed, compat_missing = ensure_compat_libs(mysqld, job)
        if compat_missing:
            raise RuntimeError('系统缺少 MySQL 运行库：%s（Debian 13 请安装 libaio1t64、libnuma1；'
                               '若仍报 libaio.so.1 缺失，插件会自动补软链）' % ', '.join(compat_missing))
        if os.path.isdir(os.path.join(payload['datadir'], 'mysql')):
            log('数据目录已初始化（%s 存在），跳过 --initialize-insecure' % payload['datadir'])
        else:
            job.phase('initialize', 70, '初始化数据目录（--initialize-insecure）')
            code, out, err = run([mysqld, '--defaults-file=' + cnf, '--initialize-insecure',
                                  '--user=' + core.MYSQL_USER], timeout=900)
            if code != 0:
                raise RuntimeError('初始化失败：%s' % (err or out)[-500:])
        errlog = os.path.join(payload['datadir'], 'error.log')
        if os.path.isfile(errlog):
            lines, _ = core.tail_lines(errlog, 6)
            for line in lines:
                log('  err| ' + line)
        job.phase('service', 82, '写入 systemd 单元并启动')
        rec = core.version_record(core.load_registry(), ver)
        rec.update(payload)
        core.write_unit(rec)
        if core.systemd_available():
            run(['systemctl', 'enable', '%s.service' % rec.get('unit')], timeout=30)
        code, out = core.service_start(rec)
        if code != 0 and not core.port_listening(payload.get('port') or 0):
            raise RuntimeError('启动失败：%s' % (out or '')[-500:])
        deadline = time.time() + 120
        ready = False
        while time.time() < deadline:
            if os.path.exists(payload['socket']):
                ready = True
                break
            time.sleep(1)
        if not ready:
            lines, _ = core.tail_lines(errlog, 20)
            raise RuntimeError('启动后 socket 未就绪：%s' % ' / '.join(lines[-4:])[:500])
        log('服务已启动，socket=%s' % payload['socket'])
        job.phase('secure', 90, '设置 root 密码并收紧账号')
        password = payload.get('root_password') or ''
        set_password(payload, password)
        job.phase('register', 96, '登记版本信息')
        manifest = {'ver': ver, 'series': series, 'method': 'binary',
                    'installed_at': int(time.time()), 'archive': archive,
                    'md5_official': official, 'md5_actual': actual,
                    'md5_match': bool(ok), 'gpg_verified': gpg_ok,
                    'port': payload['port'], 'basedir': payload['basedir'],
                    'datadir': payload['datadir'], 'host': host,
                    'cnf': cnf, 'source_url': url,
                    'size': os.path.getsize(archive) if os.path.isfile(archive) else 0}
        os.makedirs(os.path.join(core.BUILD_DIR, ver), exist_ok=True)
        core.write_json(os.path.join(core.BUILD_DIR, ver, 'manifest.json'), manifest, 0o644)

        def _register(r):
            rec2 = (r.setdefault('versions', {})).get(ver) or {}
            rec2.update({'origin': 'binary', 'installed_at': int(time.time()),
                         'method': 'binary', 'md5': md5_get(manifest),
                         'gpg': manifest.get('gpg_verified'),
                         'archive': os.path.basename(archive)})
            r['versions'][ver] = rec2
            if not r.get('default'):
                r['default'] = ver
            return True
        core.update_registry(_register)
        core.audit('install_done', {'ver': ver, 'method': 'binary',
                                    'md5_match': manifest.get('md5_match'),
                                    'gpg': manifest.get('gpg_verified')})
        job.done('MySQL %s 安装完成（端口 %s）' % (ver, payload['port']), manifest)
        return 0
    except Exception as e:
        message = str(e)
        job.fail(message)
        try:
            def _mark(r):
                rec = (r.get('versions') or {}).get(ver) or {}
                # 竞态保护：同一版本可能有并发的重试任务，失败的旧任务不能把
                # 已经安装成功的登记降级成 failed。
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


def md5_get(manifest):
    return manifest.get('md5_actual') or ''


def set_password(payload, password):
    '''用 socket 空密码登录并设置 root 密码（含 127.0.0.1 与 ::1 账号）。'''
    import pymysql
    sock = payload['socket']
    con = pymysql.connect(unix_socket=sock, user='root', password='', autocommit=True,
                          connect_timeout=15)
    try:
        with con.cursor() as cur:
            cur.execute("SELECT VERSION()")
            row = cur.fetchone()
            log('已连上实例，版本 %s' % (row[0] if row else '?'))
            if password:
                cur.execute("ALTER USER 'root'@'localhost' IDENTIFIED BY %s", (password,))
                log('已设置 root@localhost 密码（%d 位）' % len(password))
            for host in ('127.0.0.1', '::1', '%'):
                try:
                    cur.execute("CREATE USER IF NOT EXISTS 'root'@%s IDENTIFIED BY %s", (host, password))
                    cur.execute("GRANT ALL PRIVILEGES ON *.* TO 'root'@%s WITH GRANT OPTION", (host,))
                    log('已创建/更新 root@%s' % host)
                except Exception as e:
                    log('root@%s 创建失败（可忽略）：%s' % (host, str(e)[:120]))
            cur.execute('FLUSH PRIVILEGES')
    finally:
        con.close()
    # 用新密码回连一次，确认凭据可用
    import pymysql as _p
    con = _p.connect(unix_socket=sock, user='root', password=password, connect_timeout=10)
    try:
        with con.cursor() as cur:
            cur.execute('SELECT 1')
    finally:
        con.close()
    log('root 新凭据回连验证通过')


if __name__ == '__main__':
    sys.exit(main())