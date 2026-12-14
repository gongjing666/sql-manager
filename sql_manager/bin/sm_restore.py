#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""备份恢复 worker：逻辑（mysql 客户端导入）与物理（datadir 覆盖）。"""

import os
import re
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
sys.path.insert(0, HERE)

import sm_core as core                    # noqa: E402
from sm_backup import Reporter, cred_file, log   # noqa: E402


def restore_logical(payload, rep):
    ver = payload['ver']
    path = payload['path']
    target_db = payload.get('target_db') or ''
    drop_first = bool(payload.get('drop_first'))
    mysql = core.mkbins(ver, 'mysql')
    if not mysql:
        raise RuntimeError('缺少 mysql 客户端')
    cred = cred_file(ver)
    if target_db and drop_first:
        rep.phase('prepare', 8, '重建目标库 %s' % target_db)
        core.db_exec(ver, 'DROP DATABASE IF EXISTS %s' % core.qi(target_db), timeout=60)
        core.db_exec(ver, 'CREATE DATABASE %s CHARACTER SET utf8mb4' % core.qi(target_db), timeout=60)
    elif target_db:
        try:
            core.db_exec(ver, 'CREATE DATABASE IF NOT EXISTS %s CHARACTER SET utf8mb4' % core.qi(target_db), timeout=60)
        except Exception:
            pass
    open_fn = gzip.open if path.endswith('.gz') else open
    args = [mysql, '--defaults-file=' + cred, '--default-character-set=utf8mb4']
    if target_db:
        args.append(target_db)
    rep.phase('import', 15, '导入备份%s' % ('到 ' + target_db if target_db else ''))
    total = os.path.getsize(path)
    read = 0
    started = time.time()
    proc = subprocess.Popen(args, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        with open_fn(path, 'rb') as src:
            while True:
                chunk = src.read(1 << 20)
                if not chunk:
                    break
                if target_db:
                    text = chunk.decode('utf-8', 'replace')
                    if not text.endswith('\n'):
                        text += '\n'
                    text = re.sub(r'(?im)^\s*CREATE\s+DATABASE[^;]*;', '', text)
                    text = re.sub(r'(?im)^\s*USE\s+`[^`]+`\s*;', '', text)
                    chunk = text.encode('utf-8')
                proc.stdin.write(chunk)
                read += len(chunk)
                if total:
                    pct = 15 + int(75 * read / total)
                    rep.phase('import', min(90, pct), '已导入 %.1f/%.1f MB' % (
                        read / 1048576.0, total / 1048576.0))
        proc.stdin.close()
        err = proc.stderr.read()
        proc.wait(timeout=3600)
    finally:
        try:
            os.remove(cred)
        except OSError:
            pass
    if proc.returncode != 0:
        raise RuntimeError('导入失败（退出码 %d）：%s' % (proc.returncode,
                                                       (err or b'')[-600:].decode('utf-8', 'replace')))
    stderr_text = (err or b'').decode('utf-8', 'replace')
    if 'ERROR' in stderr_text:
        log('导入过程有报错（可能已部分导入）：' + stderr_text[-400:])
    return {'restored': os.path.basename(path), 'target_db': target_db,
            'elapsed': round(time.time() - started, 1), 'bytes': read,
            'warnings': stderr_text[-400:] if 'ERROR' in stderr_text else ''}


def restore_physical(payload, rep):
    ver = payload['ver']
    path = payload['path']
    rec = core.version_record(core.load_registry(), ver)
    datadir = rec.get('datadir')
    if not os.path.isdir(datadir):
        raise RuntimeError('数据目录不存在：%s' % datadir)
    rep.phase('stop', 10, '停止服务')
    core.service_stop(rec)
    deadline = time.time() + 60
    while core.service_state(rec)['running'] and time.time() < deadline:
        time.sleep(1)
    if core.service_state(rec)['running']:
        raise RuntimeError('无法停止服务，物理恢复中止')
    backup_dir = datadir + '.bak-' + time.strftime('%Y%m%d-%H%M%S')
    rep.phase('backup_current', 20, '备份当前数据目录到 %s' % backup_dir)
    try:
        shutil.move(datadir, backup_dir)
    except OSError as e:
        raise RuntimeError('移动当前数据目录失败：%s' % e)
    try:
        os.makedirs(datadir, exist_ok=True)
        rep.phase('extract', 40, '解包备份到数据目录')
        with tarfile.open(path, 'r:gz') as tar:
            tar.extractall(datadir)
        core.run_cmd(['chown', '-R', '%s:%s' % (core.MYSQL_USER, core.MYSQL_USER), datadir], timeout=300)
        rep.phase('start', 80, '启动服务')
        code, out = core.service_start(rec)
        deadline = time.time() + 120
        ok = False
        while time.time() < deadline:
            if core.db_ping(ver):
                ok = True
                break
            time.sleep(1)
        if not ok:
            raise RuntimeError('恢复后服务无法连接：%s' % (out or '')[-300:])
    except Exception as e:
        log('物理恢复失败，回滚到原数据目录：%s' % e)
        try:
            shutil.rmtree(datadir, ignore_errors=True)
            shutil.move(backup_dir, datadir)
            core.service_start(rec)
        except Exception as e2:
            log('回滚也失败了，请手工处理：%s' % e2)
        raise
    return {'restored': os.path.basename(path), 'previous_datadir': backup_dir,
            'elapsed': 0}


def main():
    if '--job' not in sys.argv:
        print('用法：sm_restore.py --job <任务目录>')
        return 2
    jd = sys.argv[sys.argv.index('--job') + 1]
    meta = core.read_json(os.path.join(jd, 'job.json'), {}) or {}
    payload = meta.get('payload') or {}
    rep = Reporter(jd)
    try:
        core.ensure_dirs()
        log('开始恢复 %s（%s）' % (payload.get('file'), payload.get('type')))
        if payload.get('type') == 'physical':
            result = restore_physical(payload, rep)
        else:
            result = restore_logical(payload, rep)
        rep.done('恢复完成：%s' % payload.get('file'), result)
        core.audit('restore_done', {'ver': payload.get('ver'),
                                    'file': payload.get('file'), 'result': result})
        return 0
    except Exception as e:
        rep.fail(str(e))
        return 1


if __name__ == '__main__':
    sys.exit(main())
