#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""逻辑备份（mysqldump）与物理备份（datadir 打包）worker。"""

import os
import sys
import json
import time
import gzip
import shutil
import tarfile
import hashlib
import subprocess

HERE = os.path.dirname(os.path.abspath(os.path.realpath(__file__)))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)

import sm_core as core                    # noqa: E402

SYSTEM_DBS = ('mysql', 'information_schema', 'performance_schema', 'sys')


def log(msg):
    print('[%s] %s' % (time.strftime('%H:%M:%S'), msg), flush=True)


class Reporter(object):
    def __init__(self, job_dir=None):
        self.job_dir = job_dir

    def state(self, **kw):
        if not self.job_dir:
            return
        st = core.read_json(os.path.join(self.job_dir, 'state.json'), {}) or {}
        st.update(kw)
        st['updated_at'] = int(time.time())
        core.write_json(os.path.join(self.job_dir, 'state.json'), st)

    def phase(self, phase, progress, message):
        log('%s（%d%%）%s' % (phase, progress, message))
        self.state(phase=phase, progress=progress, message=message)

    def done(self, message, data=None):
        self.state(status='done', phase='done', progress=100, message=message,
                   ended_at=int(time.time()), result=data or {})

    def fail(self, message):
        log('失败：' + message)
        self.state(status='failed', phase='failed', message=message, error=message,
                   ended_at=int(time.time()))


def _opt_quote(value):
    '''MySQL 选项文件里的值需要加引号，否则 # 会被当成注释、空格会截断。'''
    return '"' + str(value).replace('\\', '\\\\').replace('"', '\\"') + '"'


def cred_file(ver):
    '''生成 0600 的临时客户端凭据文件，避免密码出现在命令行。'''
    rec = core.version_record(core.load_registry(), ver)
    path = os.path.join(core.TMP_DIR, 'client-%s-%d.cnf' % (ver.replace('.', '_'), os.getpid()))
    os.makedirs(core.TMP_DIR, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write('[client]\n')
        f.write('user=%s\n' % _opt_quote(rec.get('root_user') or 'root'))
        f.write('password=%s\n' % _opt_quote(rec.get('root_password') or ''))
        f.write('socket=%s\n' % _opt_quote(rec.get('socket') or core.MYSQL_SOCKET))
        f.write('port=%s\n' % (rec.get('port') or core.MYSQL_PORT))
        f.write('protocol=SOCKET\n')
    os.chmod(path, 0o600)
    return path


def list_databases(ver):
    rows, _ = core.db_query(ver, 'SHOW DATABASES', timeout=8)
    out = []
    for r in rows:
        name = list(r.values())[0]
        if name not in SYSTEM_DBS:
            out.append(name)
    return out


def table_count(ver, databases):
    n = 0
    for db in databases:
        try:
            rows, _ = core.db_query(ver, 'SELECT COUNT(*) c FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s',
                                    params=(db,), timeout=10)
            n += int((rows[0] or {}).get('c') or 0) if rows else 0
        except Exception:
            pass
    return n


def sha256_stream(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def backup_logical(payload, rep):
    ver = payload['ver']
    rec = core.version_record(core.load_registry(), ver)
    databases = payload.get('databases') or list_databases(ver)
    if not databases:
        raise RuntimeError('没有可备份的数据库')
    mysqldump = core.mkbins(ver, 'mysqldump')
    if not mysqldump:
        raise RuntimeError('缺少 mysqldump：%s/bin/mysqldump' % rec.get('basedir'))
    cred = cred_file(ver)
    stamp = time.strftime('%Y%m%d-%H%M%S')
    folder = os.path.join(core.BACKUP_DIR, ver)
    os.makedirs(folder, exist_ok=True)
    base = '%s-%s-%ddb' % (ver, stamp, len(databases))
    raw = os.path.join(folder, base + '.sql')
    final = raw + ('.gz' if payload.get('compress') else '')
    args = [mysqldump, '--defaults-file=' + cred,
            '--single-transaction', '--quick', '--routines', '--events', '--triggers',
            '--set-gtid-purged=OFF', '--default-character-set=utf8mb4', '--hex-blob',
            '--no-tablespaces', '--databases'] + databases
    if payload.get('lock_tables'):
        args = [a for a in args if a != '--single-transaction'] + ['--lock-tables']
    rep.phase('dump', 20, '导出 %d 个库：%s' % (len(databases), ', '.join(databases)[:200]))
    t0 = time.time()
    with open(raw, 'wb') as out:
        proc = subprocess.Popen(args, stdout=out, stderr=subprocess.PIPE)
        _, err = proc.communicate()
    try:
        os.remove(cred)
    except OSError:
        pass
    if proc.returncode != 0:
        try:
            os.remove(raw)
        except OSError:
            pass
        raise RuntimeError('mysqldump 失败（退出码 %d）：%s' % (proc.returncode,
                                                             (err or b'')[-500:].decode('utf-8', 'replace')))
    size = os.path.getsize(raw)
    log('导出完成：%s（%.1f MB，%.1f 秒）' % (os.path.basename(raw), size / 1048576.0, time.time() - t0))
    if payload.get('compress'):
        rep.phase('compress', 65, '压缩备份')
        with open(raw, 'rb') as src, gzip.open(final, 'wb', compresslevel=6) as dst:
            shutil.copyfileobj(src, dst, 1 << 20)
        os.remove(raw)
    sha = sha256_stream(final)
    tables = table_count(ver, databases)
    meta = {'ver': ver, 'type': 'logical', 'created_at': int(time.time()),
            'databases': databases, 'tables': tables, 'sha256': sha,
            'size': os.path.getsize(final), 'note': payload.get('note') or '',
            'method': 'mysqldump --single-transaction', 'compress': bool(payload.get('compress')),
            'verified': False}
    core.write_json(final + '.json', meta, 0o600)
    return {'file': os.path.basename(final), 'path': final, 'size': meta['size'],
            'sha256': sha, 'tables': tables, 'databases': databases,
            'elapsed': round(time.time() - t0, 1)}


def backup_physical(payload, rep):
    ver = payload['ver']
    rec = core.version_record(core.load_registry(), ver)
    datadir = rec.get('datadir')
    if not datadir or not os.path.isdir(datadir):
        raise RuntimeError('数据目录不存在')
    stamp = time.strftime('%Y%m%d-%H%M%S')
    folder = os.path.join(core.BACKUP_DIR, ver)
    os.makedirs(folder, exist_ok=True)
    final = os.path.join(folder, '%s-%s-physical.tar.gz' % (ver, stamp))
    rep.phase('lock', 10, 'FLUSH TABLES WITH READ LOCK 获取一致性快照点')
    con = core.db_conn(ver, timeout=10)
    try:
        with con.cursor() as cur:
            cur.execute('FLUSH TABLES WITH READ LOCK')
        rep.phase('tar', 30, '打包 datadir（%s）' % datadir)
        t0 = time.time()
        skipped = []
        with tarfile.open(final, 'w:gz') as tar:
            for root, dirs, files in os.walk(datadir):
                rel = os.path.relpath(root, datadir)
                for name in files:
                    path = os.path.join(root, name)
                    if name.endswith(('.sock', '.pid', 'error.log', 'slow.log')):
                        continue
                    if name.startswith('#'):
                        continue
                    try:
                        tar.add(path, arcname=os.path.join(rel, name) if rel != '.' else name)
                    except (OSError, tarfile.TarError) as e:
                        skipped.append('%s: %s' % (name, e))
        os.remove(final + '.tmp') if os.path.exists(final + '.tmp') else None
        log('打包完成（%.1f 秒，跳过 %d 个文件）' % (time.time() - t0, len(skipped)))
    finally:
        try:
            with con.cursor() as cur:
                cur.execute('UNLOCK TABLES')
        except Exception:
            pass
        con.close()
    sha = sha256_stream(final)
    meta = {'ver': ver, 'type': 'physical', 'created_at': int(time.time()),
            'databases': ['*'], 'tables': 0, 'sha256': sha,
            'size': os.path.getsize(final), 'note': payload.get('note') or '',
            'method': 'FLUSH TABLES WITH READ LOCK + tar datadir',
            'verified': False, 'skipped': skipped[:20]}
    core.write_json(final + '.json', meta, 0o600)
    rep.phase('verify_meta', 90, '计算校验值并写入元信息')
    return {'file': os.path.basename(final), 'path': final, 'size': meta['size'],
            'sha256': sha, 'databases': ['*'], 'elapsed': 0}


def prune_old(ver, keep):
    '''同版本只保留最近 keep 份（含 .json 元信息）。'''
    folder = os.path.join(core.BACKUP_DIR, ver)
    if not os.path.isdir(folder) or keep <= 0:
        return []
    files = []
    for name in os.listdir(folder):
        if name.endswith('.json') or name.startswith('.'):
            continue
        path = os.path.join(folder, name)
        if os.path.isfile(path):
            files.append((os.path.getmtime(path), path))
    files.sort(reverse=True)
    removed = []
    for _, path in files[keep:]:
        try:
            os.remove(path)
            if os.path.isfile(path + '.json'):
                os.remove(path + '.json')
            removed.append(os.path.basename(path))
        except OSError:
            pass
    return removed


def main():
    if '--job' not in sys.argv:
        print('用法：sm_backup.py --job <任务目录>')
        return 2
    jd = sys.argv[sys.argv.index('--job') + 1]
    meta = core.read_json(os.path.join(jd, 'job.json'), {}) or {}
    payload = meta.get('payload') or {}
    rep = Reporter(jd)
    ver = payload.get('ver') or ''
    try:
        core.ensure_dirs()
        log('开始 %s 备份 %s' % (payload.get('type'), ver))
        rep.phase('prepare', 5, '准备备份')
        if not core.db_ping(ver):
            raise RuntimeError('实例未运行或无法连接')
        if payload.get('type') == 'physical':
            result = backup_physical(payload, rep)
        else:
            result = backup_logical(payload, rep)
        policy = core.load_data('backup_policy.json', {}) or {}
        keep = int((payload.get('keep') or (policy.get('defaults') or {}).get('keep') or 7))
        removed = prune_old(ver, keep)
        if removed:
            log('按保留 %d 份策略清理：%s' % (keep, ', '.join(removed)))
        result['pruned'] = removed
        rep.done('备份完成：%s（%.1f MB）' % (result['file'], result['size'] / 1048576.0), result)
        core.audit('backup_done', {'ver': ver, 'file': result['file'],
                                   'size': result['size'], 'sha256': result['sha256']})
        return 0
    except Exception as e:
        rep.fail(str(e))
        return 1


if __name__ == '__main__':
    sys.exit(main())