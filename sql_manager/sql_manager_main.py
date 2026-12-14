# -*- coding: utf-8 -*-
"""
宝塔面板插件「数据库管理器」后端主类。

面板调用链：POST /plugin?action=a&name=sql_manager&s=<方法名> → PluginLoader 反射调用
本文件 class sql_manager_main 的同名方法，args 为 POST 参数对象（dict 语义）。

所有方法返回 {'status': bool, 'msg': str, 'data': {...}}。
毫秒级返回：安装/构建/备份/恢复等长任务只 spawn 子进程并返回 job_id。
"""

import os
import sys
import re
import json
import time
import signal

_HERE = os.path.dirname(os.path.abspath(os.path.realpath(__file__)))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

# 面板只对插件主模块调用 public.mod_reload()，不会重载被 import 的兄弟模块。
# 这里在每次（重新）导入主模块时主动 reload 一遍，避免"改了子模块但面板仍旧代码"。
import importlib                               # noqa: E402
for _sm_name in ('sm_core', 'sm_inst', 'sm_svc', 'sm_db', 'sm_user', 'sm_bak', 'sm_mon'):
    if _sm_name in sys.modules:
        try:
            importlib.reload(sys.modules[_sm_name])
        except Exception:
            pass

import sm_core as core                       # noqa: E402
from sm_inst import InstMixin                # noqa: E402
from sm_svc import SvcMixin, ConfigMixin     # noqa: E402
from sm_db import DbMixin                     # noqa: E402
from sm_user import UserMixin                 # noqa: E402
from sm_bak import BackupMixin                # noqa: E402
from sm_mon import MonitorMixin               # noqa: E402


class SmBase(object):
    '''公共工具：返回信封、参数校验、版本记录、元信息缓存。'''

    def __init__(self):
        core.ensure_dirs()
        self._meta_cache = {}
        self._meta_ttl = 120
        self._count_cache = {}
        self._count_ttl = 60
        self.data = os.path.join(_HERE, 'data')

    # ---- 信封 ----
    def _ok(self, data=None, msg=''):
        return {'status': True, 'msg': msg, 'data': data}

    def _err(self, msg, code=1):
        return {'status': False, 'msg': str(msg), 'code': code}

    def _require_admin(self):
        if not core.is_admin_session():
            return self._err('需要面板管理员权限（请用 uid=1 的账号登录）')
        return None

    # ---- 参数 ----
    @staticmethod
    def _arg(args, key, default=''):
        if args is None:
            return default
        try:
            val = args.get(key, default)
        except AttributeError:
            val = getattr(args, key, default)
        if val is None:
            return default
        return val

    def _ver(self, args, required=False):
        return str(self._arg(args, 'ver', '') or '').strip()

    def _need_ver(self, args):
        """单实例：ver 可省略；传了必须等于当前实例，否则拒绝。"""
        cur = core.installed_version()
        ver = self._ver(args)
        if not cur:
            return None, self._err('尚未安装 MySQL 实例，请先在「实例」页安装')
        if ver and ver != cur:
            return None, self._err('本插件只管理一个实例（当前 %s），不接受 %s' % (cur, ver))
        return cur, None

    def _flag(self, args, key, default=False):
        raw = self._arg(args, key, None)
        if raw is None:
            return default
        if isinstance(raw, bool):
            return raw
        return str(raw).strip().lower() in ('1', 'true', 'yes', 'on')

    def _int(self, args, key, default=0, lo=None, hi=None):
        try:
            val = int(str(self._arg(args, key, default)).strip())
        except (TypeError, ValueError):
            val = default
        if lo is not None:
            val = max(lo, val)
        if hi is not None:
            val = min(hi, val)
        return val

    # ---- 注册表 ----
    def _reg(self):
        return core.load_registry()

    def _rec(self, ver):
        return core.version_record(self._reg(), ver)

    def _all_versions(self):
        '''单实例：最多一个元素。'''
        reg = self._reg()
        ver = core.installed_version()
        if not ver:
            return []
        rec = core.version_record(reg, ver)
        rec['registered'] = ver in (reg.get('versions') or {})
        return [rec]

    # ---- 元信息（带缓存）----
    def _version_meta(self, ver):
        cached = self._meta_cache.get(ver)
        if cached and time.time() - cached[0] < self._meta_ttl:
            return cached[1]
        mysqld = core.mysqld_bin()
        meta = {'full_version': '', 'compile_os': '', 'compile_machine': '',
                'distro_suffix': '', 'error': ''}
        if not os.path.isfile(mysqld):
            meta['error'] = 'mysqld 不存在'
            return meta
        code, out, err = core.run_cmd([mysqld, '--version'], timeout=6)
        text = (out or '') + (err or '')
        m = re.search(r'Ver\s+([0-9][0-9A-Za-z.\-]*)', text)
        if m:
            meta['full_version'] = m.group(1)
        m = re.search(r'for ([^\s]+) on ([^\s]+)', text)
        if m:
            meta['compile_os'] = m.group(1)
            meta['compile_machine'] = m.group(2)
        m = re.search(r'\(([^)]*)\)\s*$', text.strip())
        if m:
            meta['distro_suffix'] = m.group(1)
        if not meta['full_version']:
            meta['error'] = (text or '无法读取 mysqld 版本')[-200:]
        self._meta_cache[ver] = (time.time(), meta)
        return meta

    def _uptime(self, ver):
        try:
            rows, _ = core.db_query(ver, "SHOW GLOBAL STATUS LIKE 'Uptime'", timeout=3)
            return int(rows[0].get('Value') or 0) if rows else 0
        except Exception:
            return 0

    # ---- 版本行（供列表复用）----
    def _instance_counts(self, ver, running):
        """概览用的库数/用户数，60 秒缓存，避免每次刷新都打两条 SQL。"""
        if not running:
            return 0, 0
        cached = self._count_cache.get(ver)
        if cached and time.time() - cached[0] < self._count_ttl:
            return cached[1], cached[2]
        dbs = users = 0
        try:
            rows, _ = core.db_query(ver, "SELECT COUNT(*) AS c FROM information_schema.SCHEMATA "
                                         "WHERE SCHEMA_NAME NOT IN ('mysql','information_schema',"
                                         "'performance_schema','sys')", timeout=3)
            dbs = int((rows[0] or {}).get('c') or 0) if rows else 0
            rows, _ = core.db_query(ver, "SELECT COUNT(*) AS c FROM mysql.user", timeout=3)
            users = int((rows[0] or {}).get('c') or 0) if rows else 0
        except Exception:
            pass
        self._count_cache[ver] = (time.time(), dbs, users)
        return dbs, users

    def _version_row(self, rec):
        ver = rec.get('v') or ''
        meta = self._version_meta(ver)
        state = core.service_state(rec)
        series = rec.get('series') or core.series_of(ver)
        sdata = self._series_meta(series)
        size = 0
        try:
            size = core.dir_size(rec['datadir'], 20000)
        except Exception:
            size = 0
        dbs, users = self._instance_counts(ver, state['running'])
        return {
            'v': ver,
            'series': series,
            'patch': ver,
            'full_version': meta.get('full_version') or ver,
            'status': ('running' if state['running'] else
                       ('installing' if rec.get('origin') == 'installing' else 'stopped')),
            'running': state['running'],
            'pid': state['pid'],
            'port': rec.get('port') or 0,
            'socket': rec.get('socket') or '',
            'socket_ready': bool(rec.get('socket') and os.path.exists(rec['socket'])),
            'datadir': rec.get('datadir') or '',
            'basedir': rec.get('basedir') or '',
            'size': size,
            'lts': bool(sdata.get('lts')),
            'eol': sdata.get('eol') or '',
            # is_eol 才是「已停服」的判据；eol 只是计划日期（8.4 的 eol=2032-04-30 不应显示 EOL 徽标）
            'is_eol': (sdata.get('policy') == 'eol'),
            'policy': sdata.get('policy') or '',
            'origin': rec.get('origin') or 'binary',
            'incomplete': rec.get('origin') == 'installing',
            'started_at': rec.get('installed_at') or 0,
            'uptime': self._uptime(ver) if state['running'] else 0,
            'dbs': dbs,
            'users': users,
        }

    def _series_meta(self, series):
        for item in (core.load_data('release_series.json', {}) or {}).get('items', []):
            if item.get('series') == series:
                return item
        return {}

    def _releases_db(self):
        return core.load_data('releases.json', {}) or {}


class JobsMixin(object):
    '''任务中心的公共端点。'''

    def _job_public(self, item):
        st = item.get('state') or {}
        scope = item.get('scope') or {}
        return {'job_id': item['job_id'], 'kind': item.get('kind') or '',
                'title': item.get('title') or '',
                'ver': scope.get('ver') or (item.get('payload') or {}).get('ver') or '',
                'status': item.get('status') or 'unknown',
                'phase': st.get('phase') or '',
                'progress': st.get('progress') or 0,
                'message': st.get('message') or '',
                'error': st.get('error') or '',
                'created_at': item.get('created_at') or 0,
                'started_at': st.get('started_at') or 0,
                'ended_at': st.get('ended_at') or 0,
                'payload': item.get('payload') or {}}

    def job_state(self, args):
        job_id = str(self._arg(args, 'job_id', '') or '').strip()
        if not core.JOB_RE.match(job_id):
            return self._err('任务号不合法')
        jd = core.job_dir(job_id)
        if not os.path.isdir(jd):
            return self._err('任务不存在')
        st = core.job_state(job_id)
        tail, truncated = core.tail_lines(os.path.join(jd, 'task.log'), 120)
        meta = core.job_meta(job_id)
        return self._ok({'job_id': job_id, 'state': st, 'log_lines': len(tail),
                         'tail': tail, 'log_truncated': truncated,
                         'title': meta.get('title') or job_id,
                         'kind': meta.get('kind') or ''})

    def job_log(self, args):
        job_id = str(self._arg(args, 'job_id', '') or '').strip()
        if not core.JOB_RE.match(job_id):
            return self._err('任务号不合法')
        offset = self._int(args, 'offset', 0, 0)
        path = os.path.join(core.job_dir(job_id), 'task.log')
        if not os.path.isfile(path):
            return self._ok({'next': 0, 'lines': []})
        with open(path, 'rb') as f:
            f.seek(max(0, offset))
            chunk = f.read(262144)
            next_off = f.tell()
        return self._ok({'next': next_off,
                         'lines': chunk.decode('utf-8', 'replace').splitlines()})

    def job_list(self, args=None):
        want_ver = str(self._arg(args, 'ver', '') or '').strip()
        want_kind = str(self._arg(args, 'kind', '') or '').strip()
        want_status = str(self._arg(args, 'status', '') or '').strip()
        rows = []
        for item in core.list_jobs()[:200]:
            row = self._job_public(item)
            if want_ver and row['ver'] != want_ver:
                continue
            if want_kind and row['kind'] != want_kind:
                continue
            if want_status and row['status'] != want_status:
                continue
            rows.append(row)
        return self._ok({'jobs': rows[:120]})

    def jobs_summary(self, args=None):
        rows = [self._job_public(i) for i in core.list_jobs()]
        running = [r for r in rows if r['status'] == 'running']
        failed = [r for r in rows if r['status'] == 'failed']
        return self._ok({'total': len(rows), 'running': len(running),
                         'failed': len(failed),
                         'running_jobs': [{'job_id': r['job_id'], 'title': r['title'],
                                           'progress': r['progress'], 'phase': r['phase']}
                                          for r in running[:10]]})

    def job_cancel(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        job_id = str(self._arg(args, 'job_id', '') or '').strip()
        if not core.JOB_RE.match(job_id):
            return self._err('任务号不合法')
        jd = core.job_dir(job_id)
        if not os.path.isdir(jd):
            return self._err('任务不存在')
        st = core.job_state(job_id)
        if st.get('status') not in ('running', 'queued'):
            return self._err('任务已结束，无需取消')
        pid = int(st.get('pid') or 0)
        killed = False
        if pid and core.pid_alive(pid, st.get('pid_start') or 0):
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(os.getpgid(pid), sig)
                except Exception:
                    try:
                        os.kill(pid, sig)
                    except Exception:
                        pass
                time.sleep(0.6)
                if not core.pid_alive(pid, st.get('pid_start') or 0):
                    killed = True
                    break
        core.update_job(job_id, status='cancelled', phase='cancelled',
                        message='已取消', ended_at=int(time.time()))
        core.audit('job_cancel', {'job_id': job_id, 'killed': killed})
        return self._ok({'job_id': job_id, 'cancelled': True, 'killed': killed})


class LogsMixin(object):
    '''错误日志 / 慢查询 / binlog 列表与尾部读取。'''

    KINDS = ('error', 'slow', 'general', 'binlog', 'task')

    def _log_targets(self, ver):
        rec = self._rec(ver)
        datadir = rec.get('datadir') or os.path.join(core.DATADIR_ROOT, ver)
        return {
            'error': os.path.join(datadir, 'error.log'),
            'slow': os.path.join(datadir, 'slow.log'),
            'general': os.path.join(datadir, 'general.log'),
            'binlog': datadir,
            'task': core.LOG_DIR,
        }

    def logs_files(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        targets = self._log_targets(ver)
        files = []
        for kind in ('error', 'slow', 'general'):
            path = targets[kind]
            exists = os.path.isfile(path)
            files.append({'kind': kind, 'path': path, 'exists': exists,
                          'size': os.path.getsize(path) if exists else 0,
                          'mtime': int(os.path.getmtime(path)) if exists else 0})
        binlogs = []
        try:
            rows, _ = core.db_query(ver, 'SHOW BINARY LOGS', timeout=5)
            binlogs = [{'name': r.get('Log_name'), 'size': int(r.get('File_size') or 0)}
                       for r in rows]
        except Exception:
            binlogs = []
        return self._ok({'files': files, 'dir': targets['binlog'], 'binlogs': binlogs})

    def logs_tail(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        kind = str(self._arg(args, 'kind', 'error') or 'error').strip()
        if kind not in self.KINDS:
            return self._err('日志类型不支持')
        lines_n = self._int(args, 'lines', 200, 10, 5000)
        path = self._log_targets(ver).get(kind)
        if kind == 'task' or not path or not os.path.isfile(path):
            return self._ok({'path': path or '', 'lines': [], 'truncated': False,
                             'missing': True})
        lines, truncated = core.tail_lines(path, lines_n)
        return self._ok({'path': path, 'lines': lines, 'truncated': truncated})

    def logs_errors(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        out = {'error_log': [], 'slow_log': [], 'count': 0}
        targets = self._log_targets(ver)
        if os.path.isfile(targets['error']):
            out['error_log'], _ = core.tail_lines(targets['error'], 80)
        if os.path.isfile(targets['slow']):
            out['slow_log'], _ = core.tail_lines(targets['slow'], 80)
        out['count'] = len(out['error_log']) + len(out['slow_log'])
        return self._ok(out)


class sql_manager_main(SmBase, JobsMixin, LogsMixin, InstMixin, SvcMixin, ConfigMixin,
                      DbMixin, UserMixin, BackupMixin, MonitorMixin):
    '''面板插件主类：方法名即前端 s= 参数。'''

    # ---- 页面自检 ----
    def ping(self, args=None):
        return self._ok({'pong': True, 'plugin': 'sql_manager',
                         'mysql_root': core.MYSQL_ROOT, 'data': core.DATA_ROOT,
                         'client': core.db_available(), 'gevent_safe': True})

    def _instance_env(self):
        ver = core.installed_version()
        if not ver:
            return None
        rec = core.version_record(self._reg(), ver)
        state = core.service_state(rec)
        return {'v': ver, 'series': core.series_of(ver), 'running': state['running'],
                'pid': state.get('pid') or 0, 'port': rec.get('port'),
                'socket': rec.get('socket'), 'basedir': rec.get('basedir'),
                'datadir': rec.get('datadir'), 'cnf': rec.get('cnf'),
                'origin': rec.get('origin') or ''}

    def get_env(self, args=None):
        info = {}
        try:
            with open(os.path.join(_HERE, 'info.json'), 'r', encoding='utf-8') as f:
                info = json.load(f)
        except Exception:
            pass
        reg = self._reg()
        host = core.host_info()
        client = ''
        for ver in core.installed_versions()[:1]:
            client = core.mkbins(ver, 'mysql')
        return self._ok({
            'plugin': {'name': info.get('name', 'sql_manager'),
                       'title': info.get('title', '数据库管理器'),
                       'version': info.get('versions', ''), 'path': _HERE},
            'panel': {'path': core.PANEL_PATH, 'version': core.panel_version(),
                      'python': sys.executable},
            'mysql': {'root': core.MYSQL_ROOT, 'datadir': core.DATADIR_ROOT,
                      'socket': core.MYSQL_SOCKET, 'port': core.MYSQL_PORT,
                      'cnf': core.MYSQL_CNF,
                      'installed': core.installed_versions(), 'client': client,
                      'version_pl': core.read_version_pl()},
            'instance': self._instance_env(),
            'panel_integration': core.panel_recognized(),
            'single_instance': True,
            'data': {'root': core.DATA_ROOT, 'registry': core.REGISTRY,
                     'managed': len((reg.get('versions') or {})),
                     'backups': core.BACKUP_DIR, 'jobs': core.JOBS_DIR},
            'observer': self._observer_state(),
            'host': host,
            'systemd': core.systemd_available(),
        })

    def _observer_state(self):
        reg = self._reg()
        enabled = bool((reg.get('observer') or {}).get('enabled', True))
        last_sample = 0
        if os.path.isfile(core.OBSERVER_DB):
            try:
                import sqlite3
                con = sqlite3.connect('file:%s?mode=ro' % core.OBSERVER_DB, uri=True, timeout=2)
                try:
                    row = con.execute('SELECT MAX(ts) FROM samples').fetchone()
                    last_sample = int(row[0] or 0) if row else 0
                finally:
                    con.close()
            except Exception:
                last_sample = 0
        pid = 0
        try:
            with open(core.OBSERVER_PID, 'r') as f:
                pid = int((f.read() or '0').strip() or 0)
        except Exception:
            pid = 0
        db_file = core.OBSERVER_DB
        return {'enabled': enabled, 'running': core.pid_alive(pid), 'pid': pid,
                'last_sample': last_sample, 'db': db_file,
                'db_size': os.path.getsize(db_file) if os.path.isfile(db_file) else 0,
                'interval': 5, 'retention_days': 7}

    def get_overview(self, args=None):
        rows = [self._version_row(rec) for rec in self._all_versions()]
        running = [r for r in rows if r['running']]
        jobs = [self._job_public(i) for i in core.list_jobs()[:6]]
        health = self._health(rows)
        panel = core.panel_recognized()
        return self._ok({
            'versions': rows,
            'instance': rows[0] if rows else None,
            'single_instance': True,
            'panel': panel,
            'count': len(rows),
            'running': len(running),
            'jobs': jobs,
            'summary': {'running': len([j for j in jobs if j['status'] == 'running']),
                        'failed': len([j for j in jobs if j['status'] == 'failed']),
                        'total': len(jobs)},
            'observer': self._observer_state(),
            'health': health,
            'host': core.host_info(),
        })

    def _health(self, rows):
        alerts = []
        score = 100
        panel = core.panel_recognized()
        if rows and not panel.get('recognized'):
            score -= 15
            alerts.append({'level': 'warn', 'title': '面板集成未完成',
                           'detail': '面板原生「数据库」功能可能无法使用该实例，去「面板集成」一键修复。',
                           'fix': 'panel'})
        if not rows:
            return {'score': 0, 'level': 'idle', 'alerts': [
                {'level': 'info', 'title': '尚未安装 MySQL',
                 'detail': '到「安装」页选择一个 LTS 版本开始。', 'fix': 'install'}]}
        for row in rows:
            ver = row['v']
            if row['policy'] == 'eol':
                score -= 10
                alerts.append({'level': 'warn', 'title': 'MySQL %s 已 EOL' % ver,
                               'detail': '该版本已停止安全更新，建议迁移到 8.4 或 9.7 LTS。',
                               'fix': 'upgrade:%s' % ver})
            if not row['running'] and row['origin'] != 'installing':
                score -= 5
                alerts.append({'level': 'info', 'title': 'MySQL %s 未运行' % ver,
                               'detail': '服务已安装但当前未启动。', 'fix': 'service:%s' % ver})
            if row['running']:
                diag = self._quick_diag(ver)
                for item in diag.get('alerts', []):
                    alerts.append(item)
                score -= min(30, int(diag.get('penalty') or 0))
        score = max(0, min(100, score))
        level = 'ok' if score >= 85 else ('warn' if score >= 60 else 'risk')
        return {'score': score, 'level': level, 'alerts': alerts[:12]}

    def _quick_diag(self, ver):
        '''概览用轻量体检：只看 3 个关键指标，失败静默。'''
        out = {'alerts': [], 'penalty': 0}
        try:
            rows, _ = core.db_query(ver, 'SHOW GLOBAL STATUS WHERE Variable_name IN '
                                          "('Threads_connected','Slow_queries',"
                                          "'Innodb_buffer_pool_reads','Innodb_buffer_pool_read_requests',"
                                          "'Uptime')", timeout=3)
            st = {r['Variable_name']: r['Value'] for r in rows}
        except Exception:
            return out
        try:
            rec = self._rec(ver)
            maxc = 151
            rows2, _ = core.db_query(ver, "SHOW VARIABLES LIKE 'max_connections'", timeout=3)
            if rows2:
                maxc = int(rows2[0]['Value'] or 151)
            conns = int(st.get('Threads_connected') or 0)
            ratio = conns * 100.0 / max(1, maxc)
            if ratio >= 85:
                out['alerts'].append({'level': 'risk', 'title': '连接数接近上限（%d/%d）' % (conns, maxc),
                                      'detail': '继续增长将拒绝新连接。', 'fix': 'config:%s' % ver})
                out['penalty'] += 15
            reads = int(st.get('Innodb_buffer_pool_reads') or 0)
            reqs = int(st.get('Innodb_buffer_pool_read_requests') or 0)
            if reqs > 10000:
                hit = (1 - reads * 1.0 / reqs) * 100
                if hit < 99:
                    out['alerts'].append({'level': 'warn',
                                          'title': '缓冲池命中率偏低（%.2f%%）' % hit,
                                          'detail': '物理读偏多，考虑增大 innodb_buffer_pool_size。',
                                          'fix': 'config:%s' % ver})
                    out['penalty'] += 10
            slow = int(st.get('Slow_queries') or 0)
            uptime = max(1, int(st.get('Uptime') or 1))
            if slow > 0 and slow * 3600.0 / uptime > 60:
                out['alerts'].append({'level': 'warn', 'title': '慢查询偏多（累计 %d）' % slow,
                                      'detail': '看慢查询日志定位缺索引语句。',
                                      'fix': 'slow:%s' % ver})
                out['penalty'] += 5
        except Exception:
            pass
        return out


if __name__ == '__main__':
    # 本地命令行自测：python3 sql_manager_main.py ping
    m = sql_manager_main()
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'ping'
    payload = {}
    for item in sys.argv[2:]:
        if '=' in item:
            k, v = item.split('=', 1)
            payload[k] = v
    print(json.dumps(getattr(m, cmd)(payload), ensure_ascii=False, indent=2))