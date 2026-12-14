# -*- coding: utf-8 -*-
"""监控：采集器状态、时间序列快照、诊断、InnoDB 与复制状态。"""

import os
import re
import time
import sqlite3
import subprocess

import sm_core as core

RANGES = {'5m': 300, '1h': 3600, '6h': 21600, '24h': 86400}


class MonitorMixin(object):

    def _obs_enabled(self):
        reg = self._reg()
        return bool((reg.get('observer') or {}).get('enabled', True))

    def _sqlite(self, readonly=True):
        if not os.path.isfile(core.OBSERVER_DB):
            return None
        try:
            if readonly:
                uri = 'file:%s?mode=ro' % core.OBSERVER_DB
                con = sqlite3.connect(uri, uri=True, timeout=3)
            else:
                con = sqlite3.connect(core.OBSERVER_DB, timeout=5)
            con.row_factory = sqlite3.Row
            return con
        except Exception:
            return None

    def monitor_status(self, args=None):
        st = self._observer_state()
        out = dict(st)
        points = 0
        last_ts = 0
        versions = []
        con = self._sqlite()
        if con is not None:
            try:
                cur = con.cursor()
                cur.execute('SELECT COUNT(*) c, MAX(ts) t FROM samples')
                row = cur.fetchone()
                points = int(row['c'] or 0) if row else 0
                last_ts = int(row['t'] or 0) if row else 0
                cur.execute('SELECT ver, COUNT(*) c, MAX(ts) t FROM samples GROUP BY ver')
                versions = [{'ver': r['ver'], 'points': int(r['c'] or 0), 'last': int(r['t'] or 0)}
                            for r in cur.fetchall()]
            except Exception:
                pass
            finally:
                con.close()
        out.update({'points': points, 'last_sample': last_ts,
                    'stale': bool(last_ts and time.time() - last_ts > 120),
                    'versions': versions,
                    'db_file': core.OBSERVER_DB,
                    'db_size': os.path.getsize(core.OBSERVER_DB) if os.path.isfile(core.OBSERVER_DB) else 0})
        # 契约（docs/API.md）：采集器状态嵌在 observer 下；同时保留顶层字段兼容早期调用
        observer = dict(st)
        observer.update({'points': points, 'last_sample': last_ts,
                         'stale': out['stale'], 'db_size': out['db_size'],
                         'versions': versions})
        out['observer'] = observer
        return self._ok(out)

    def monitor_toggle(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        enabled = self._flag(args, 'enabled', True)

        def _set(r):
            r.setdefault('observer', {})['enabled'] = enabled
            return True
        core.update_registry(_set)
        script = os.path.join(core.PLUGIN_PATH, 'bin', 'observer.sh')
        try:
            subprocess.Popen(['bash', script, 'restart' if enabled else 'stop'],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True, close_fds=True)
        except Exception as e:
            return self._err('采集器操作失败：%s' % e)
        core.audit('monitor_toggle', {'enabled': enabled})
        return self._ok({'enabled': enabled}, '采集器已%s' % ('启动' if enabled else '停止'))

    def monitor_snapshot(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        rng = str(self._arg(args, 'range', '1h') or '1h').strip()
        if rng not in RANGES:
            rng = '1h'
        window = RANGES[rng]
        now = int(time.time())
        since = now - window
        bucket = {'5m': 5, '1h': 30, '6h': 120, '24h': 300}[rng]
        points = []
        summary = {}
        sources = {'observer': False, 'server': False, 'uptime': 0}
        con = self._sqlite()
        if con is not None:
            try:
                cur = con.cursor()
                cur.execute(
                    'SELECT (ts/%d)*%d AS b, AVG(qps) qps, AVG(tps) tps, MAX(conns) conns,' % (bucket, bucket) +
                    '       AVG(threads_running) threads_running, AVG(bps_in) bps_in, AVG(bps_out) bps_out,' +
                    '       SUM(slow) slow, AVG(selects) selects, AVG(inserts) inserts,' +
                    '       AVG(updates) updates, AVG(deletes) deletes, AVG(hit_rate) hit_rate,' +
                    '       MAX(deadlocks) deadlocks, MAX(uptime) uptime' +
                    '  FROM samples WHERE ver=? AND ts>=? GROUP BY b ORDER BY b ASC',
                    (ver, since))
                for r in cur.fetchall():
                    points.append({'ts': int(r['b']),
                                   'qps': round(float(r['qps'] or 0), 2),
                                   'tps': round(float(r['tps'] or 0), 2),
                                   'conns': int(r['conns'] or 0),
                                   'threads_running': round(float(r['threads_running'] or 0), 1),
                                   'bps_in': round(float(r['bps_in'] or 0), 1),
                                   'bps_out': round(float(r['bps_out'] or 0), 1),
                                   'slow': int(r['slow'] or 0),
                                   'selects': round(float(r['selects'] or 0), 2),
                                   'inserts': round(float(r['inserts'] or 0), 2),
                                   'updates': round(float(r['updates'] or 0), 2),
                                   'deletes': round(float(r['deletes'] or 0), 2),
                                   'hit_rate': round(float(r['hit_rate'] or 0), 3),
                                   'deadlocks': int(r['deadlocks'] or 0),
                                   'uptime': int(r['uptime'] or 0)})
                sources['observer'] = bool(points)
                if points:
                    qps_vals = [p['qps'] for p in points]
                    summary = {'qps_avg': round(sum(qps_vals) / len(qps_vals), 2),
                               'qps_max': max(qps_vals),
                               'conns_max': max(p['conns'] for p in points),
                               'slow_total': sum(p['slow'] for p in points),
                               'points': len(points)}
            except Exception:
                points = []
            finally:
                con.close()
        latest = points[-1] if points else {}
        state = core.service_state(self._rec(ver))
        if state['running']:
            try:
                rows, _ = core.db_query(ver, ("SELECT Variable_name, Value FROM information_schema.GLOBAL_STATUS "
                                               "WHERE Variable_name IN ('Uptime','Threads_connected','Threads_running')"),
                                        timeout=4)
                live = {r['Variable_name']: r['Value'] for r in rows}
                sources['server'] = True
                sources['uptime'] = int(live.get('Uptime') or 0)
                if not latest:
                    latest = {'conns': int(live.get('Threads_connected') or 0),
                              'threads_running': int(live.get('Threads_running') or 0),
                              'uptime': sources['uptime'], 'ts': now}
            except Exception:
                pass
        return self._ok({'range': rng, 'window': window, 'bucket': bucket,
                         'points': points, 'latest': latest, 'summary': summary,
                         'sources': sources, 'now': now,
                         'observer': self._observer_state()})

    def monitor_diagnose(self, args):
        ver = self._ver(args)
        reg = self._reg()
        checks = []
        penalty = 0

        def add(cid, title, level, detail, fix=''):
            nonlocal penalty
            checks.append({'id': cid, 'title': title, 'level': level,
                           'detail': detail, 'fix': fix})
            penalty += {'ok': 0, 'warn': 8, 'risk': 16}.get(level, 0)

        obs = self._observer_state()
        if not obs.get('enabled'):
            add('enabled', '采集器已关闭', 'risk', '监控页不会有新数据', 'monitor_toggle')
        elif not obs.get('running'):
            add('running', '采集器未运行', 'risk', 'db/observer.pid 无有效进程', 'observer.sh install')
        else:
            add('running', '采集器进程', 'ok', 'pid=%s，间隔 5s' % obs.get('pid'))
        if not os.path.isfile(core.OBSERVER_DB):
            add('db', '监控库不存在', 'risk', '采集器尚未写入任何样本', 'observer.sh install')
        else:
            st = self.monitor_status({})['data']
            if st.get('last_sample') and st['stale']:
                add('stale', '样本过旧', 'warn',
                    '最后一条样本 %d 秒前，采集器可能卡住' % (time.time() - st['last_sample']),
                    'observer.sh restart')
            else:
                add('stale', '样本新鲜度', 'ok', '共 %d 条样本，最近 %d 秒前' % (
                    st.get('points') or 0, int(time.time() - (st.get('last_sample') or time.time()))))
        if not ver:
            return self._ok({'score': max(0, 100 - penalty), 'checks': checks, 'ver': ''})
        rec = self._rec(ver)
        running = core.service_state(rec)['running']
        if not running:
            add('svc', '实例未运行', 'warn', 'MySQL 未启动，无法采集服务端指标', 'service_action')
        else:
            add('svc', '实例运行中', 'ok', '端口 %s' % (rec.get('port') or ''))
            try:
                rows, _ = core.db_query(ver, "SHOW VARIABLES LIKE 'slow_query_log'", timeout=4)
                on = rows and str(rows[0]['Value']).upper() in ('ON', '1')
                add('slow', '慢查询日志', 'ok' if on else 'warn',
                    '已开启' if on else '未开启，慢查询趋势不可见',
                    '' if on else 'config')
            except Exception as e:
                add('slow', '慢查询日志', 'warn', '读取失败：%s' % str(e)[:120], '')
        con = self._sqlite()
        has_ver_points = False
        if con is not None:
            try:
                cur = con.cursor()
                cur.execute('SELECT COUNT(*) c FROM samples WHERE ver=? AND ts>?',
                            (ver, int(time.time()) - 3600))
                row = cur.fetchone()
                has_ver_points = bool(row and row['c'])
            except Exception:
                pass
            finally:
                con.close()
        if has_ver_points:
            add('points', '该版本时间序列', 'ok', '最近 1 小时有样本')
        else:
            add('points', '该版本时间序列', 'warn', '最近 1 小时没有样本（实例未运行或刚启动）', '')
        score = max(0, min(100, 100 - penalty))
        return self._ok({'score': score, 'checks': checks, 'ver': ver,
                         'level': 'ok' if score >= 85 else ('warn' if score >= 60 else 'risk')})

    def monitor_replication(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        out = {'configured': False, 'replicas': [], 'master': {}}
        rows = []
        for stmt in ('SHOW REPLICA STATUS', 'SHOW SLAVE STATUS'):
            try:
                rows, _ = core.db_query(ver, stmt, timeout=6)
                if rows:
                    break
            except Exception:
                rows = []
        if rows:
            out['configured'] = True
            for r in rows:
                out['replicas'].append({
                    'channel': r.get('Channel_Name') or r.get('Master_Host') or 'default',
                    'source_host': r.get('Source_Host') or r.get('Master_Host') or '',
                    'source_port': r.get('Source_Port') or r.get('Master_Port') or 0,
                    'io_running': r.get('Replica_IO_Running') or r.get('Slave_IO_Running') or '',
                    'sql_running': r.get('Replica_SQL_Running') or r.get('Slave_SQL_Running') or '',
                    'seconds_behind': r.get('Seconds_Behind_Source') if 'Seconds_Behind_Source' in r else r.get('Seconds_Behind_Master'),
                    'last_error': r.get('Last_Error') or r.get('Last_SQL_Error') or '',
                    'gtid': r.get('Executed_Gtid_Set') or '',
                })
        try:
            rows, _ = core.db_query(ver, "SHOW VARIABLES LIKE 'server_id'", timeout=4)
            out['master'] = {'server_id': rows[0]['Value'] if rows else ''}
            rows, _ = core.db_query(ver, 'SHOW MASTER STATUS', timeout=4)
            if rows:
                out['master'].update({'file': rows[0].get('File') or '',
                                      'pos': rows[0].get('Position') or 0,
                                      'binlog_do_db': rows[0].get('Binlog_Do_DB') or ''})
        except Exception:
            pass
        return self._ok(out)

    def monitor_innodb(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        data = core.load_data('monitor_metrics.json', {}) or {}
        out = {'sections': {}, 'raw_excerpt': '', 'metrics': {}}
        try:
            rows, _ = core.db_query(ver, 'SHOW GLOBAL STATUS', timeout=8)
            st = {r['Variable_name']: r['Value'] for r in rows}
        except Exception as e:
            return self._err('读取状态失败：%s' % e)

        def num(key, default=0):
            try:
                return float(st.get(key) or default)
            except (TypeError, ValueError):
                return default
        reqs = num('Innodb_buffer_pool_read_requests')
        reads = num('Innodb_buffer_pool_reads')
        pages_total = num('Innodb_buffer_pool_pages_total')
        pages_free = num('Innodb_buffer_pool_pages_free')
        out['sections']['buffer_pool'] = {
            'hit_rate': round((1 - reads / reqs) * 100, 3) if reqs else 0,
            'read_requests': int(reqs), 'disk_reads': int(reads),
            'pages_total': int(pages_total), 'pages_free': int(pages_free),
            'used_ratio': round((pages_total - pages_free) * 100 / pages_total, 2) if pages_total else 0,
            'size': int(pages_total * 16384),
            'dirty_pages': int(num('Innodb_buffer_pool_pages_dirty')),
        }
        out['sections']['io'] = {
            'data_reads': int(num('Innodb_data_reads')),
            'data_writes': int(num('Innodb_data_writes')),
            'data_read_bytes': int(num('Innodb_data_read')),
            'data_written_bytes': int(num('Innodb_data_written')),
            'log_written_bytes': int(num('Innodb_os_log_written')),
            'log_waits': int(num('Innodb_log_waits')),
        }
        out['sections']['locks'] = {
            'row_lock_waits': int(num('Innodb_row_lock_waits')),
            'row_lock_time_ms': int(num('Innodb_row_lock_time')),
            'deadlocks': int(num('Innodb_deadlocks')),
            'current_row_locks': int(num('Innodb_row_lock_current_waits')),
        }
        out['sections']['rows'] = {
            'rows_read': int(num('Innodb_rows_read')),
            'rows_inserted': int(num('Innodb_rows_inserted')),
            'rows_updated': int(num('Innodb_rows_updated')),
            'rows_deleted': int(num('Innodb_rows_deleted')),
        }
        try:
            rows, _ = core.db_query(ver, 'SHOW ENGINE INNODB STATUS', timeout=10)
            raw = (rows[0].get('Status') if rows else '') or ''
            out['raw_excerpt'] = raw[:6000]
            out['deadlock_section'] = self._innodb_section(raw, 'LATEST DETECTED DEADLOCK')
            out['transactions_section'] = self._innodb_section(raw, 'TRANSACTIONS')
        except Exception as e:
            out['raw_excerpt'] = '读取失败：%s' % str(e)[:200]
        out['metrics'] = data.get('derived') or {}
        out['health_rules'] = data.get('health') or []
        return self._ok(out)

    @staticmethod
    def _innodb_section(raw, header):
        start = raw.find(header)
        if start < 0:
            return ''
        rest = raw[start + len(header):]
        end = rest.find('---')
        return (rest[:end] if end > 0 else rest[:3000]).strip()[:3000]

    def monitor_slowlog(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        lines = self._int(args, 'lines', 200, 10, 2000)
        rec = self._rec(ver)
        path = os.path.join(rec.get('datadir') or '', 'slow.log')
        if not os.path.isfile(path):
            return self._ok({'path': path, 'lines': [], 'missing': True})
        content, truncated = core.tail_lines(path, lines)
        return self._ok({'path': path, 'lines': content, 'truncated': truncated})