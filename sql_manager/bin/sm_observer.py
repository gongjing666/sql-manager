#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
监控采集器：每 5 秒采样一次，写入 sqlite（/www/server/sql_manager/db/monitor.sqlite3）。
独立进程运行，不占面板请求；指标为 SHOW GLOBAL STATUS 的派生值。

启动：systemd 单元 sql-manager-observer.service，或 bin/observer.sh start（nohup 兜底）。
"""

import os
import sys
import json
import time
import signal
import sqlite3

HERE = os.path.dirname(os.path.abspath(os.path.realpath(__file__)))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)

import sm_core as core                    # noqa: E402

STOP = {'flag': False}

SCHEMA = '''
CREATE TABLE IF NOT EXISTS samples (
  ts INTEGER NOT NULL,
  ver TEXT NOT NULL,
  qps REAL DEFAULT 0, tps REAL DEFAULT 0,
  conns INTEGER DEFAULT 0, threads_running INTEGER DEFAULT 0,
  bps_in REAL DEFAULT 0, bps_out REAL DEFAULT 0,
  slow REAL DEFAULT 0, selects REAL DEFAULT 0, inserts REAL DEFAULT 0,
  updates REAL DEFAULT 0, deletes REAL DEFAULT 0,
  hit_rate REAL DEFAULT 0, tmp_disk_ratio REAL DEFAULT 0,
  deadlocks INTEGER DEFAULT 0, uptime INTEGER DEFAULT 0,
  PRIMARY KEY (ts, ver)
);
CREATE INDEX IF NOT EXISTS idx_samples_ver_ts ON samples(ver, ts);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
'''


def log(msg):
    print('[%s] %s' % (time.strftime('%Y-%m-%d %H:%M:%S'), msg), flush=True)


def on_signal(signum, frame):
    STOP['flag'] = True
    log('收到信号 %s，准备退出' % signum)


def open_db():
    os.makedirs(os.path.dirname(core.OBSERVER_DB), exist_ok=True)
    con = sqlite3.connect(core.OBSERVER_DB, timeout=10)
    con.executescript(SCHEMA)
    con.commit()
    return con


def write_pid():
    os.makedirs(core.DB_DIR, exist_ok=True)
    with open(core.OBSERVER_PID, 'w') as f:
        f.write(str(os.getpid()))
    os.chmod(core.OBSERVER_PID, 0o600)


def collect(ver, prev):
    '''采样一次，返回 (row_dict, new_prev)。row 为派生速率。'''
    rows, _ = core.db_query(ver, 'SHOW GLOBAL STATUS', timeout=6)
    st = {r['Variable_name']: r['Value'] for r in rows}
    now = int(time.time())

    def num(key):
        try:
            return float(st.get(key) or 0)
        except (TypeError, ValueError):
            return 0.0

    counters = ('Questions', 'Com_commit', 'Com_rollback', 'Bytes_received', 'Bytes_sent',
                'Com_select', 'Com_insert', 'Com_update', 'Com_delete', 'Slow_queries',
                'Innodb_buffer_pool_reads', 'Innodb_buffer_pool_read_requests',
                'Created_tmp_disk_tables', 'Created_tmp_tables', 'Innodb_deadlocks')
    cur = {k: num(k) for k in counters}
    dt = max(0.001, now - (prev.get('ts') or now)) if prev else 1.0
    def rate(key):
        if not prev:
            return 0.0
        delta = cur[key] - (prev.get('counters') or {}).get(key, cur[key])
        if delta < 0:
            delta = 0.0
        return round(delta / dt, 3)
    reads = cur['Innodb_buffer_pool_reads']
    reqs = cur['Innodb_buffer_pool_read_requests']
    hit = round((1 - reads / reqs) * 100, 3) if reqs > 0 else 100.0
    tmp_total = cur['Created_tmp_tables']
    tmp_disk = cur['Created_tmp_disk_tables']
    row = {
        'ts': now, 'ver': ver,
        'qps': rate('Questions'),
        'tps': round(rate('Com_commit') + rate('Com_rollback'), 3),
        'conns': int(num('Threads_connected')),
        'threads_running': int(num('Threads_running')),
        'bps_in': rate('Bytes_received'),
        'bps_out': rate('Bytes_sent'),
        'slow': rate('Slow_queries'),
        'selects': rate('Com_select'),
        'inserts': rate('Com_insert'),
        'updates': rate('Com_update'),
        'deletes': rate('Com_delete'),
        'hit_rate': hit,
        'tmp_disk_ratio': round(tmp_disk * 100.0 / tmp_total, 2) if tmp_total else 0.0,
        'deadlocks': int(cur['Innodb_deadlocks']),
        'uptime': int(num('Uptime')),
    }
    return row, {'ts': now, 'counters': cur}


def prune(con, retention_days=7):
    cutoff = int(time.time()) - retention_days * 86400
    cur = con.cursor()
    cur.execute('DELETE FROM samples WHERE ts < ?', (cutoff,))
    deleted = cur.rowcount
    con.commit()
    if deleted:
        log('清理过期样本 %d 条' % deleted)
    try:
        con.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        con.commit()
    except Exception:
        pass


def main():
    core.ensure_dirs()
    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    write_pid()
    log('采集器启动 pid=%d，间隔 5 秒' % os.getpid())
    con = open_db()
    prev = {}
    last_prune = 0
    last_report = 0
    interval = 5
    while not STOP['flag']:
        started = time.time()
        reg = core.load_registry()
        enabled = bool((reg.get('observer') or {}).get('enabled', True))
        if not enabled:
            log('采集已关闭，退出')
            break
        versions = core.installed_versions()
        for ver in versions:
            rec = core.version_record(reg, ver)
            state = core.service_state(rec)
            if not state['running']:
                continue
            try:
                row, prev[ver] = collect(ver, prev.get(ver))
                con.execute(
                    'INSERT OR REPLACE INTO samples (ts, ver, qps, tps, conns, threads_running,'
                    ' bps_in, bps_out, slow, selects, inserts, updates, deletes, hit_rate,'
                    ' tmp_disk_ratio, deadlocks, uptime)'
                    ' VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (row['ts'], row['ver'], row['qps'], row['tps'], row['conns'],
                     row['threads_running'], row['bps_in'], row['bps_out'], row['slow'],
                     row['selects'], row['inserts'], row['updates'], row['deletes'],
                     row['hit_rate'], row['tmp_disk_ratio'], row['deadlocks'], row['uptime']))
                con.commit()
                if time.time() - last_report > 60:
                    log('采样 %s：qps=%.2f conns=%d hit=%.2f%%' % (
                        ver, row['qps'], row['conns'], row['hit_rate']))
                    last_report = time.time()
            except Exception as e:
                log('采样 %s 失败：%s' % (ver, str(e)[:160]))
        if time.time() - last_prune > 3600:
            try:
                prune(con, int((reg.get('observer') or {}).get('retention_days') or 7))
            except Exception as e:
                log('清理失败：%s' % str(e)[:160])
            last_prune = time.time()
        spent = time.time() - started
        sleep_for = max(0.5, interval - spent)
        for _ in range(int(sleep_for * 10)):
            if STOP['flag']:
                break
            time.sleep(0.1)
    con.close()
    try:
        if os.path.isfile(core.OBSERVER_PID):
            with open(core.OBSERVER_PID) as f:
                if (f.read().strip() or '0') == str(os.getpid()):
                    os.remove(core.OBSERVER_PID)
    except OSError:
        pass
    log('采集器退出')
    return 0


if __name__ == '__main__':
    sys.exit(main())
