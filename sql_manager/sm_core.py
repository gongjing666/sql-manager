# -*- coding: utf-8 -*-
"""
SQL Manager 共享层：路径、注册表、MySQL 客户端、服务控制、任务与审计。

设计约束（面板勘察结论见 docs/PANEL-FINDINGS.md）：
  1. 面板是 gevent 单线程，主类方法必须毫秒级返回；安装/备份等长任务交给
     bin/ 下的独立进程，主类只读写状态文件。
  2. 面板会覆盖 install/*.sh，所有可执行脚本放插件自己的 bin/。
  3. 所有 MySQL 访问走 pymysql（面板 pyenv 自带 2.2.8），不拼接 shell 命令。
"""

import os
import re
import sys
import json
import time
import stat
import fcntl
import hashlib
import subprocess

PANEL_PATH = '/www/server/panel'
PLUGIN_PATH = os.path.dirname(os.path.abspath(__file__))
if not os.path.isdir(PANEL_PATH):
    PANEL_PATH = os.path.dirname(os.path.dirname(PLUGIN_PATH))

# ---- 面板标准路径（v1.1.0 起接管，单实例）----
# 面板代码里这些路径是硬编码的：
#   class/panelPlugin.py:  /www/server/mysql/bin
#   class/tools.py:        /www/server/mysql/version.pl
#   class/panelTask.py:    /www/server/mysql/bin/mysqldump
#   class/db_mysql.py:     /etc/my.cnf 的 socket/port + config.mysql_root 密码
#   script/restart_database.py: /etc/init.d/mysqld restart
MYSQL_ROOT = '/www/server/mysql'              # basedir（面板硬编码）
DATADIR_ROOT = '/www/server/data'             # datadir（面板标准）
MYSQL_SOCKET = '/tmp/mysql.sock'              # 面板标准 socket
MYSQL_PORT = 3306                             # 面板标准端口
MYSQL_CNF = '/etc/my.cnf'                     # 面板从这里读 socket/port
MYSQL_PID = '/www/server/data/mysqld.pid'
MYSQL_VERSION_PL = '/www/server/mysql/version.pl'
INITD_MYSQLD = '/etc/init.d/mysqld'
UNIT_NAME = 'mysqld'
# 面板 v13 把表拆到多个 sqlite 文件，映射关系在 /www/server/panel/config/databases.json。
# config 表（含 mysql_root）实际在 data/db/panel.db；另两个是老版本/兜底位置。
PANEL_DB_CANDIDATES = (
    '/www/server/panel/data/db/panel.db',
    '/www/server/panel/data/db/default.db',
    '/www/server/panel/data/default.db',
)
PANEL_DB = PANEL_DB_CANDIDATES[0]


def panel_db_path():
    '''找到真正存放 config 表（mysql_root 字段）的面板库。'''
    import sqlite3
    fallback = ''
    for path in PANEL_DB_CANDIDATES:
        if not os.path.isfile(path):
            continue
        fallback = fallback or path
        try:
            con = sqlite3.connect('file:%s?mode=ro' % path, uri=True, timeout=3)
            try:
                con.execute('SELECT mysql_root FROM config WHERE id=1').fetchone()
                return path
            finally:
                con.close()
        except Exception:
            continue
    return fallback
RUN_ROOT = MYSQL_ROOT                         # 兼容旧引用（运行目录已并入标准路径）
DATA_ROOT = '/www/server/sql_manager'         # 插件运行目录（不随插件重装丢失）
JOBS_DIR = os.path.join(DATA_ROOT, 'jobs')
SNAP_DIR = os.path.join(DATA_ROOT, 'snapshots')
BACKUP_DIR = os.path.join(DATA_ROOT, 'backups')
LOG_DIR = os.path.join(DATA_ROOT, 'logs')
RUN_DIR = os.path.join(DATA_ROOT, 'run')          # 兼容旧记录
RUN_ROOT = os.path.join(MYSQL_ROOT, 'run')        # 每版本运行目录（mysql 用户可访问）
CACHE_DIR = os.path.join(DATA_ROOT, 'cache')
DOWNLOADS_DIR = os.path.join(CACHE_DIR, 'downloads')
BUILD_DIR = os.path.join(DATA_ROOT, 'builds')
DB_DIR = os.path.join(DATA_ROOT, 'db')
TMP_DIR = os.path.join(DATA_ROOT, 'tmp')
REGISTRY = os.path.join(DB_DIR, 'registry.json')
OBSERVER_PID = os.path.join(DB_DIR, 'observer.pid')
OBSERVER_DB = os.path.join(DB_DIR, 'monitor.sqlite3')
AUDIT_LOG = os.path.join(LOG_DIR, 'audit.jsonl')

PY = '/www/server/panel/pyenv/bin/python3'
MYSQL_USER = 'mysql'
PATCH_RE = re.compile(r'^\d{1,2}\.\d{1,2}\.\d{1,2}(\.\d{1,2})?$')  # 兼容 9.7.4.1 这类热修复版本
SERIES_RE = re.compile(r'^\d{1,2}\.(\d{1,2})$')
JOB_RE = re.compile(r'^[a-z0-9][a-z0-9-]{2,63}$')
IDENT_RE = re.compile(r'^[A-Za-z0-9_$][A-Za-z0-9_$.-]{0,63}$')
USER_RE = re.compile(r'^[A-Za-z0-9_.][A-Za-z0-9_.$-]{0,31}$')
BACKUP_RE = re.compile(r'^[A-Za-z0-9_][A-Za-z0-9_.-]{2,120}$')


# ------------------------------------------------------------------ 基础 IO

def ensure_dirs():
    for d in (MYSQL_ROOT, DATADIR_ROOT, DATA_ROOT, JOBS_DIR, SNAP_DIR, BACKUP_DIR,
              LOG_DIR, RUN_DIR, RUN_ROOT, CACHE_DIR, DOWNLOADS_DIR, BUILD_DIR, DB_DIR, TMP_DIR):
        try:
            os.makedirs(d, exist_ok=True)
        except OSError:
            pass
    # mysqld 以 mysql 用户运行，运行目录必须让它可进入（socket/pid/my.cnf 都在这里）
    try:
        import pwd
        info = pwd.getpwnam(MYSQL_USER)
        os.chown(RUN_ROOT, info.pw_uid, info.pw_gid)
        os.chmod(RUN_ROOT, 0o750)
    except (KeyError, OSError, ImportError):
        pass
    for d in (DATA_ROOT, JOBS_DIR, SNAP_DIR, BACKUP_DIR, DB_DIR):
        try:
            os.chmod(d, 0o700)
        except OSError:
            pass


def read_json(path, default=None):
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def write_json(path, data, mode=0o600):
    tmp = path + '.tmp%d' % os.getpid()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    try:
        os.chmod(path, mode)
    except OSError:
        pass
    return data


def load_data(name, default=None):
    return read_json(os.path.join(PLUGIN_PATH, 'data', name), default)


def result_ok(data=None, msg=''):
    return {'status': True, 'msg': msg, 'data': data}


def result_err(msg, code=1):
    return {'status': False, 'msg': msg, 'code': code}


def sha256_file(path, bufsize=1 << 20):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(bufsize), b''):
            h.update(chunk)
    return h.hexdigest()


def md5_file(path, bufsize=1 << 20):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(bufsize), b''):
            h.update(chunk)
    return h.hexdigest()


def dir_size(path, limit_files=200000):
    total = 0
    n = 0
    for root, dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.lstat(os.path.join(root, name)).st_size
            except OSError:
                pass
            n += 1
            if n > limit_files:
                return total
    return total


def tail_lines(path, count=200, max_bytes=2 << 20):
    '''读文件尾部若干行，不整文件载入内存。'''
    count = max(1, min(int(count or 200), 5000))
    try:
        size = os.path.getsize(path)
    except OSError:
        return [], False
    with open(path, 'rb') as f:
        if size > max_bytes:
            f.seek(size - max_bytes)
            data = f.read()
            truncated = True
        else:
            data = f.read()
            truncated = False
    lines = data.decode('utf-8', 'replace').splitlines()
    if truncated and lines:
        lines = lines[1:]
    return lines[-count:], truncated


# ------------------------------------------------------------------ 进程 / 锁

def proc_start_time(pid):
    try:
        with open('/proc/%d/stat' % int(pid), 'r') as f:
            parts = f.read().rsplit(')', 1)[-1].split()
        return int(parts[19])
    except Exception:
        return 0


def pid_alive(pid, start_time=0):
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0 or not os.path.exists('/proc/%d' % pid):
        return False
    try:
        with open('/proc/%d/stat' % pid, 'r') as f:
            state = f.read().rsplit(')', 1)[-1].split()[0]
        if state == 'Z':
            return False
    except Exception:
        return False
    if start_time and proc_start_time(pid) != int(start_time):
        return False
    return True


class file_lock(object):
    '''跨进程文件锁，写注册表/状态时避免并发覆盖。'''

    def __init__(self, path, timeout=10.0):
        self.path = path
        self.timeout = timeout
        self.fh = None

    def __enter__(self):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        self.fh = open(self.path, 'a+')
        end = time.time() + self.timeout
        while True:
            try:
                fcntl.flock(self.fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                return self
            except OSError:
                if time.time() > end:
                    self.fh.close()
                    self.fh = None
                    raise RuntimeError('等待文件锁超时')
                time.sleep(0.05)

    def __exit__(self, *exc):
        if self.fh:
            try:
                fcntl.flock(self.fh.fileno(), fcntl.LOCK_UN)
            finally:
                self.fh.close()
                self.fh = None
        return False


def run_cmd(cmd, timeout=15, cwd=None, env=None):
    '''执行命令，返回 (code, stdout, stderr)。永不抛异常。'''
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           cwd=cwd, env=env, start_new_session=True)
        return p.returncode, (p.stdout or ''), (p.stderr or '')
    except subprocess.TimeoutExpired:
        return 124, '', '命令超时（%ss）' % timeout
    except Exception as e:
        return 1, '', str(e)


# ------------------------------------------------------------------ 权限 / 审计

def is_admin_session():
    try:
        from flask import session, has_request_context
        if not has_request_context():
            return True          # CLI 与任务进程
        uid = session.get('uid')
        return uid == 1
    except Exception:
        return True


def audit(action, detail=None, uid=None):
    try:
        if uid is None:
            try:
                from flask import session
                uid = str(session.get('uid', 'cli'))
            except Exception:
                uid = 'cli'
        line = json.dumps({'ts': int(time.time()), 'uid': str(uid), 'action': action,
                           'detail': detail}, ensure_ascii=False)
        os.makedirs(LOG_DIR, exist_ok=True)
        with open(AUDIT_LOG, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except Exception:
        pass


# ------------------------------------------------------------------ 注册表

def _empty_registry():
    return {'schema': 1, 'versions': {}, 'ports': {}, 'default': '',
            'observer': {'enabled': True}, 'backups': {}}


def load_registry():
    reg = read_json(REGISTRY, None)
    if not isinstance(reg, dict):
        reg = _empty_registry()
    for key, val in _empty_registry().items():
        reg.setdefault(key, val)
    return reg


def save_registry(reg):
    return write_json(REGISTRY, reg, 0o600)


def update_registry(fn):
    '''加锁读改写注册表。fn(reg) 就地修改并返回任意值。'''
    ensure_dirs()
    with file_lock(os.path.join(DB_DIR, 'registry.lock')):
        reg = load_registry()
        out = fn(reg)
        save_registry(reg)
        return out


def version_record(reg, ver=''):
    '''单实例记录：路径一律用面板标准路径，注册表只保存凭据/来源等元信息。'''
    ver = ver or installed_version()
    versions = reg.get('versions') or {}
    rec = versions.get(ver) or {}
    if not rec and ver:
        # 兜底：单实例下按系列匹配（mysqld --version 报 9.7.4，而登记键可能是 9.7.4.1）
        same = [k for k in versions if series_of(k) == series_of(ver)]
        if len(same) == 1:
            ver = same[0]
            rec = versions.get(ver) or {}
    out = dict(rec)
    if not out and not ver:
        return {}
    out['v'] = ver
    out['series'] = series_of(ver) if ver else ''
    out['basedir'] = MYSQL_ROOT
    out['datadir'] = DATADIR_ROOT
    out['rundir'] = '/www/server/data'
    out['socket'] = MYSQL_SOCKET
    out['pid_file'] = MYSQL_PID
    out['cnf'] = MYSQL_CNF
    out['unit'] = UNIT_NAME
    out['port'] = MYSQL_PORT
    out.setdefault('root_user', 'root')
    return out


def current_record():
    reg = load_registry()
    return version_record(reg, installed_version())


def read_version_pl():
    '''面板标记文件里的版本（如 "8.4" 或 "8.4.13"）。'''
    try:
        with open(MYSQL_VERSION_PL, 'r', encoding='utf-8', errors='replace') as f:
            return (f.read() or '').strip()
    except OSError:
        return ''


def write_version_pl(ver):
    '''写 /www/server/mysql/version.pl（面板用它识别已装版本）。

    写完整补丁号（如 9.7.4.1），因为 mysqld --version 只报 9.7.4，
    热修号（.1）只能靠这里保存；面板的版本判断用的是子串（'9.7' in version），不受影响。
    '''
    text = ver if PATCH_RE.match(str(ver or '')) else series_of(ver)
    os.makedirs(MYSQL_ROOT, exist_ok=True)
    with open(MYSQL_VERSION_PL, 'w', encoding='utf-8') as f:
        f.write(text + '\n')
    try:
        os.chmod(MYSQL_VERSION_PL, 0o644)
    except OSError:
        pass
    return MYSQL_VERSION_PL


def mysqld_bin():
    return os.path.join(MYSQL_ROOT, 'bin', 'mysqld')


def mysql_installed():
    return os.path.isfile(mysqld_bin())


def installed_version():
    '''单实例：返回补丁号（如 8.4.13 / 9.7.4.1），未安装返回空串。

    注意：mysqld --version 只报三段（9.7.4），热修号（.1）不会出现在其中，
    所以优先用 version.pl / 注册表校正，避免「9.7.4」查不到「9.7.4.1」的登记而丢密码。
    '''
    if not mysql_installed():
        return ''
    pl = read_version_pl()
    if PATCH_RE.match(pl):
        return pl
    meta = detect_version()
    detected = ''
    if meta.get('full_version'):
        m = re.match(r'^(\d+\.\d+\.\d+(?:\.\d+)?)', meta['full_version'])
        if m:
            detected = m.group(1)
    reg = load_registry()
    keys = list((reg.get('versions') or {}).keys())
    if detected:
        # 精确命中直接用
        if detected in keys:
            return detected
        # 单实例：同系列只登记了一个版本时，以登记为准（补齐热修号）
        same = [k for k in keys if series_of(k) == series_of(detected)]
        if len(same) == 1:
            return same[0]
        return detected
    if pl:
        return pl
    return ''


_META_CACHE = {}


def detect_version(force=False):
    '''读 mysqld --version（按 mtime 缓存）。'''
    path = mysqld_bin()
    meta = {'full_version': '', 'compile_os': '', 'compile_machine': '', 'error': ''}
    if not os.path.isfile(path):
        return meta
    try:
        stamp = os.path.getmtime(path)
    except OSError:
        stamp = 0
    cached = _META_CACHE.get('v')
    if cached and not force and cached[0] == stamp:
        return cached[1]
    code, out, err = run_cmd([path, '--version'], timeout=6)
    text = (out or '') + (err or '')
    m = re.search(r'Ver\s+([0-9][0-9A-Za-z.\-]*)', text)
    if m:
        meta['full_version'] = m.group(1)
    m = re.search(r'for ([^\s]+) on ([^\s]+)', text)
    if m:
        meta['compile_os'] = m.group(1)
        meta['compile_machine'] = m.group(2)
    _META_CACHE['v'] = (stamp, meta)
    return meta


def installed_versions():
    '''单实例：只有 0 或 1 个元素。'''
    ver = installed_version()
    return [ver] if ver else []


def ver_tuple(v):
    parts = []
    for p in str(v).replace('-', '.').split('.'):
        try:
            parts.append(int(p))
        except ValueError:
            parts.append(0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)


def series_of(ver):
    parts = str(ver).split('.')
    return '.'.join(parts[:2]) if len(parts) >= 2 else str(ver)


def mkbins(ver, name):
    '''取可执行文件路径（单实例：/www/server/mysql/bin/<name>）；缺失返回空串。'''
    path = os.path.join(MYSQL_ROOT, 'bin', name)
    return path if os.path.isfile(path) else ''


def free_port(start=3306, end=3400):
    '''挑一个本机未监听且注册表未占用的端口。'''
    reg = load_registry()
    used = set()
    for rec in (reg.get('versions') or {}).values():
        try:
            used.add(int(rec.get('port') or 0))
        except (TypeError, ValueError):
            pass
    import socket as _socket
    for port in range(start, end + 1):
        if port in used:
            continue
        s = _socket.socket(_socket.AF_INET, _socket.SOCK_STREAM)
        try:
            s.settimeout(0.25)
            if s.connect_ex(('127.0.0.1', port)) != 0:
                return port
        finally:
            s.close()
    return 0


def port_listening(port):
    import socket as _socket
    s = _socket.socket(_socket.AF_INET, _socket.SOCK_STREAM)
    try:
        s.settimeout(0.25)
        return s.connect_ex(('127.0.0.1', int(port))) == 0
    except Exception:
        return False
    finally:
        s.close()


# ------------------------------------------------------------------ MySQL 访问

def _client_lib():
    try:
        import pymysql
        import pymysql.cursors  # noqa: F401
        return pymysql
    except ImportError:
        # 面板 pyenv 之外的解释器（如系统 python3）补充路径
        pyenv = '/www/server/panel/pyenv/lib/python3.13/site-packages'
        if os.path.isdir(pyenv) and pyenv not in sys.path:
            sys.path.insert(0, pyenv)
        try:
            import pymysql
            import pymysql.cursors  # noqa: F401
            return pymysql
        except ImportError:
            return None


def db_available():
    return _client_lib() is not None


def db_conn(ver, db=None, timeout=5, autocommit=True, as_dict=True):
    '''连接某版本实例。优先 unix socket（root@localhost），失败回落到 TCP。'''
    pymysql = _client_lib()
    if pymysql is None:
        raise RuntimeError('缺少 pymysql，请在面板 pyenv 下运行')
    rec = version_record(load_registry(), ver)
    if not rec:
        raise RuntimeError('版本 %s 未登记，请先安装' % ver)
    kwargs = {
        'user': rec.get('root_user') or 'root',
        'password': rec.get('root_password') or '',
        'database': db,
        'charset': 'utf8mb4',
        'autocommit': autocommit,
        'connect_timeout': max(2, int(timeout)),
        'read_timeout': max(4, int(timeout) + 5),
        'write_timeout': max(4, int(timeout) + 5),
        'cursorclass': pymysql.cursors.DictCursor if as_dict else pymysql.cursors.Cursor,
    }
    sock = rec.get('socket') or ''
    last = None
    attempts = []
    if sock and os.path.exists(sock):
        attempts.append(dict(kwargs, unix_socket=sock))
    attempts.append(dict(kwargs, host='127.0.0.1', port=int(rec.get('port') or 3306)))
    for kw in attempts:
        try:
            return pymysql.connect(**kw)
        except Exception as e:
            last = e
    raise RuntimeError('连接 MySQL %s 失败：%s' % (ver, last))


def jsonable_row(row):
    '''把 pymysql 返回的 datetime/Decimal/bytes 转成可 JSON 序列化的值。

    面板用 flask.jsonify 序列化返回值，任何非 JSON 类型都会让整个接口报
    「错误的响应」，所以在查询层统一清洗。
    '''
    import datetime as _dt
    import decimal as _dec
    out = {}
    for key, val in row.items():
        if isinstance(val, _dt.datetime):
            out[key] = val.strftime('%Y-%m-%d %H:%M:%S')
        elif isinstance(val, _dt.date):
            out[key] = val.isoformat()
        elif isinstance(val, _dt.timedelta):
            out[key] = int(val.total_seconds())
        elif isinstance(val, _dec.Decimal):
            out[key] = float(val)
        elif isinstance(val, (bytes, bytearray)):
            out[key] = val.decode('utf-8', 'replace')
        else:
            out[key] = val
    return out


def db_query(ver, sql, params=None, db=None, timeout=8, limit=0):
    '''执行查询返回 list[dict]。limit>0 时截断。'''
    con = db_conn(ver, db=db, timeout=timeout)
    try:
        with con.cursor() as cur:
            # params 为空时传 None：否则 pymysql 会对 SQL 做 % 格式化，语句里的 @'%' 会报错
            cur.execute(sql, params if params else None)
            rows = cur.fetchall() or []
            rows = [jsonable_row(r) if isinstance(r, dict) else r for r in rows]
        if limit and len(rows) > limit:
            return rows[:limit], True
        return rows, False
    finally:
        try:
            con.close()
        except Exception:
            pass


def db_exec(ver, sql, params=None, db=None, timeout=20):
    '''执行写语句，返回影响行数。'''
    con = db_conn(ver, db=db, timeout=timeout)
    try:
        with con.cursor() as cur:
            return cur.execute(sql, params if params else None)
    finally:
        try:
            con.close()
        except Exception:
            pass


def db_ping(ver, timeout=3):
    try:
        rows, _ = db_query(ver, 'SELECT 1 AS ok', timeout=timeout)
        return bool(rows)
    except Exception:
        return False


def qi(name):
    '''反引号包裹标识符（先校验，防注入）。'''
    if not IDENT_RE.match(str(name or '')):
        raise ValueError('标识符不合法：%s' % name)
    return '`%s`' % str(name).replace('`', '``')


def qs(text):
    '''单引号转义字符串，仅用于无法参数化的位置（如 GRANT 库名）。'''
    return "'" + str(text).replace('\\', '\\\\').replace("'", "''") + "'"


# ------------------------------------------------------------------ 服务控制

UNIT_DIR = '/etc/systemd/system'


UNIT_DIR = '/etc/systemd/system'


def systemd_available():
    return os.path.isdir('/run/systemd/system') and os.path.isfile('/usr/bin/systemctl')


INITD_TMPL = '''#!/bin/bash
### BEGIN INIT INFO
# Provides:          mysqld
# Required-Start:    $remote_fs $syslog $network
# Required-Stop:     $remote_fs $syslog $network
# Default-Start:     2 3 4 5
# Default-Stop:      0 1 6
# Short-Description: MySQL Server (installed by sql_manager plugin)
### END INIT INFO
# 面板通过 /etc/init.d/mysqld 起停 MySQL（class/tools.py、script/restart_database.py）。
# 优先走 systemd 单元，容器等无 systemd 环境退化为直接起 mysqld。

BASEDIR='{basedir}'
CNF='{cnf}'
PIDFILE='{pidfile}'
SOCKET='{socket}'
USER='{user}'

have_systemd() {{ [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; }}

start_mysql() {{
  if have_systemd; then systemctl start mysqld.service; return $?; fi
  if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then echo 'mysqld already running'; return 0; fi
  su -s /bin/sh "$USER" -c "$BASEDIR/bin/mysqld --defaults-file=$CNF --daemonize"
}}

stop_mysql() {{
  if have_systemd; then systemctl stop mysqld.service; return $?; fi
  local pid=''
  [ -f "$PIDFILE" ] && pid=$(cat "$PIDFILE")
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid"; for i in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || return 0; sleep 1; done; kill -9 "$pid" 2>/dev/null; return 0
  fi
  return 0
}}

case "$1" in
  start)   start_mysql ;;
  stop)    stop_mysql ;;
  restart) stop_mysql; sleep 1; start_mysql ;;
  reload)  start_mysql ;;
  status)  if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then echo 'MySQL is running'; exit 0; else echo 'MySQL is stopped'; exit 3; fi ;;
  *) echo "Usage: $0 start|stop|restart|status"; exit 2 ;;
esac
'''


def render_unit(rec):
    return '\n'.join([
        '[Unit]',
        'Description=MySQL Server (SQL Manager, panel-compatible)',
        'After=network.target',
        '',
        '[Service]',
        'Type=simple',
        'User=%s' % MYSQL_USER,
        'Group=%s' % MYSQL_USER,
        'ExecStart="%s/bin/mysqld" "--defaults-file=%s"' % (rec['basedir'], rec['cnf']),
        'ExecReload=/bin/kill -HUP $MAINPID',
        'Restart=on-failure',
        'RestartSec=5',
        'LimitNOFILE=65535',
        'TimeoutSec=300',
        '',
        '[Install]',
        'WantedBy=multi-user.target',
        '',
    ])


def unit_path(rec=None):
    return os.path.join(UNIT_DIR, '%s.service' % UNIT_NAME)


def write_unit(rec):
    '''写面板约定的 /etc/init.d/mysqld 与 systemd mysqld.service。返回 init.d 路径。'''
    content = INITD_TMPL.format(basedir=rec['basedir'], cnf=rec['cnf'],
                                pidfile=rec.get('pid_file') or MYSQL_PID,
                                socket=rec.get('socket') or MYSQL_SOCKET,
                                user=MYSQL_USER)
    old = ''
    try:
        with open(INITD_MYSQLD, 'r', encoding='utf-8', errors='replace') as f:
            old = f.read()
    except OSError:
        pass
    if old != content:
        with open(INITD_MYSQLD, 'w', encoding='utf-8') as f:
            f.write(content)
        os.chmod(INITD_MYSQLD, 0o755)
    if systemd_available():
        path = unit_path()
        unit = render_unit(rec)
        old_unit = ''
        try:
            with open(path, 'r', encoding='utf-8', errors='replace') as f:
                old_unit = f.read()
        except OSError:
            pass
        if old_unit != unit:
            with open(path, 'w', encoding='utf-8') as f:
                f.write(unit)
            os.chmod(path, 0o644)
            run_cmd(['systemctl', 'daemon-reload'], timeout=20)
    return INITD_MYSQLD


def service_state(rec=None):
    pid = 0
    pf = (rec or {}).get('pid_file') or MYSQL_PID
    if pf and os.path.isfile(pf):
        try:
            with open(pf, 'r') as f:
                pid = int((f.read() or '0').strip().split()[0])
        except Exception:
            pid = 0
    alive = pid_alive(pid)
    listening = port_listening((rec or {}).get('port') or MYSQL_PORT)
    via = 'pidfile'
    if not alive and systemd_available():
        code, out, _ = run_cmd(['systemctl', 'is-active', '%s.service' % UNIT_NAME], timeout=5)
        if out.strip() == 'active':
            code2, out2, _ = run_cmd(['systemctl', 'show', '-p', 'MainPID', '--value',
                                       '%s.service' % UNIT_NAME], timeout=5)
            try:
                pid = int(out2.strip() or 0)
            except ValueError:
                pid = 0
            alive = pid_alive(pid) or bool(listening)
            via = 'systemd'
    return {'running': bool(alive or listening), 'pid': pid if alive else 0,
            'via': via, 'listening': bool(listening)}


def service_start(rec=None):
    code, out, err = run_cmd(['/etc/init.d/mysqld', 'start'], timeout=300)
    return code, (out + err).strip()


def service_stop(rec=None):
    code, out, err = run_cmd(['/etc/init.d/mysqld', 'stop'], timeout=180)
    return code, (out + err).strip()


def service_restart(rec=None):
    if systemd_available():
        run_cmd(['systemctl', 'enable', '%s.service' % UNIT_NAME], timeout=30)
    code, out, err = run_cmd(['/etc/init.d/mysqld', 'restart'], timeout=300)
    return code, (out + err).strip()


# ---------------------------------------------------------------- 面板集成

def panel_mysql_root():
    '''读面板库 config.mysql_root（面板用它连 MySQL）。'''
    try:
        import sqlite3
        con = sqlite3.connect(panel_db_path(), timeout=5)
        try:
            row = con.execute('SELECT mysql_root FROM config WHERE id=1').fetchone()
            return (row[0] or '') if row else ''
        finally:
            con.close()
    except Exception:
        return ''


def set_panel_mysql_root(password):
    '''把 root 密码写进面板 config.mysql_root，让面板原生「数据库」功能能连上。'''
    import sqlite3
    con = sqlite3.connect(panel_db_path(), timeout=10)
    try:
        cur = con.cursor()
        cur.execute('UPDATE config SET mysql_root=? WHERE id=1', (password,))
        if cur.rowcount == 0:
            try:
                cur.execute('INSERT INTO config (id, mysql_root) VALUES (1, ?)', (password,))
            except Exception:
                pass
        con.commit()
        row = cur.execute('SELECT mysql_root FROM config WHERE id=1').fetchone()
        return (row[0] or '') if row else ''
    finally:
        con.close()


def panel_recognized():
    '''面板是否已能识别本插件安装的 MySQL（路径/版本标记/服务脚本/凭据齐全）。'''
    rec = current_record()
    checks = {
        'basedir': os.path.isdir(os.path.join(MYSQL_ROOT, 'bin')),
        'mysqld': mysql_installed(),
        'version_pl': os.path.isfile(MYSQL_VERSION_PL) and bool(read_version_pl()),
        'initd': os.path.isfile(INITD_MYSQLD) and os.access(INITD_MYSQLD, os.X_OK),
        'cnf_socket': False, 'cnf_port': False, 'mysql_root': False,
    }
    try:
        with open(MYSQL_CNF, 'r', encoding='utf-8', errors='replace') as f:
            text = f.read()
        checks['cnf_socket'] = ('socket' in text) and ('/tmp/mysql.sock' in text)
        checks['cnf_port'] = bool(re.search(r'^\s*port\s*=\s*3306\s*$', text, re.M))
    except OSError:
        pass
    pw = panel_mysql_root()
    mine = (rec or {}).get('root_password') or ''
    checks['mysql_root'] = bool(pw) and bool(mine) and pw == mine
    return {'recognized': all(checks.values()), 'checks': checks,
            'record': {k: (rec or {}).get(k) for k in ('v', 'port', 'root_user')}}

# ------------------------------------------------------------------ 任务框架

def job_dir(job_id):
    return os.path.join(JOBS_DIR, job_id)


def new_job(kind, title, payload, scope=None, script='sm_task.py', args=None):
    '''建任务目录并 spawn 独立 worker。返回 job_id。'''
    ensure_dirs()
    ts = time.strftime('%Y%m%d-%H%M%S')
    base = '%s-%s-%s' % (kind, str((payload or {}).get('ver') or 'x').replace('.', ''),
                         ts)
    job_id = base
    n = 2
    while os.path.exists(job_dir(job_id)):
        job_id = '%s-%d' % (base, n)
        n += 1
    jd = job_dir(job_id)
    os.makedirs(jd, 0o700)
    write_json(os.path.join(jd, 'job.json'), {'kind': kind, 'title': title,
                                              'payload': payload or {},
                                              'scope': scope or {},
                                              'created_at': int(time.time())})
    write_json(os.path.join(jd, 'state.json'), {'status': 'running', 'phase': 'prepare',
                                                'progress': 0, 'message': '准备中',
                                                'started_at': int(time.time())})
    log_path = os.path.join(jd, 'task.log')
    worker = os.path.join(PLUGIN_PATH, 'bin', script)
    py = PY if os.path.isfile(PY) else (sys.executable or 'python3')
    cmd = [py, worker, '--job', jd]
    if args:
        cmd.extend(args)
    env = dict(os.environ)
    env.update({'PYTHONIOENCODING': 'utf-8', 'PYTHONDONTWRITEBYTECODE': '1',
                'SM_PLUGIN': PLUGIN_PATH})
    try:
        with open(log_path, 'ab') as log:
            proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT,
                                    start_new_session=True, close_fds=True, env=env)
    except Exception as e:
        write_json(os.path.join(jd, 'state.json'),
                   {'status': 'failed', 'phase': 'spawn', 'progress': 0,
                    'message': '启动失败', 'error': str(e), 'ended_at': int(time.time())})
        raise
    st = read_json(os.path.join(jd, 'state.json'), {}) or {}
    st.update({'pid': proc.pid, 'pid_start': proc_start_time(proc.pid)})
    write_json(os.path.join(jd, 'state.json'), st)
    return job_id


def job_state(job_id):
    return read_json(os.path.join(job_dir(job_id), 'state.json'), {}) or {}


def job_meta(job_id):
    return read_json(os.path.join(job_dir(job_id), 'job.json'), {}) or {}


def list_jobs():
    out = []
    if not os.path.isdir(JOBS_DIR):
        return out
    for name in os.listdir(JOBS_DIR):
        jd = job_dir(name)
        if not os.path.isdir(jd):
            continue
        meta = job_meta(name)
        st = job_state(name)
        out.append({'job_id': name, 'kind': meta.get('kind') or '',
                    'title': meta.get('title') or name,
                    'payload': meta.get('payload') or {},
                    'scope': meta.get('scope') or {},
                    'created_at': meta.get('created_at') or 0,
                    'state': st, 'status': st.get('status') or 'unknown'})
    out.sort(key=lambda x: (x.get('created_at') or 0, x.get('job_id')), reverse=True)
    return out


def update_job(job_id, **fields):
    st = job_state(job_id)
    st.update(fields)
    write_json(os.path.join(job_dir(job_id), 'state.json'), st)
    return st


def logs(message, level='info'):
    '''worker 内使用：同时写 stdout 与任务日志（stdout 已重定向到 task.log）。'''
    line = '[%s] %s' % (time.strftime('%H:%M:%S'), message)
    print(line, flush=True)


# ------------------------------------------------------------------ 其它

def panel_version():
    for path in ('/www/server/panel/class/common.py', '/www/server/panel/data/version.pl'):
        try:
            with open(path, 'r', encoding='utf-8', errors='replace') as f:
                text = f.read()
            m = re.search(r"version\s*=\s*'([0-9.]+)'", text)
            if m:
                return m.group(1)
            m = re.search(r'([0-9]+\.[0-9]+\.[0-9]+)', text)
            if m:
                return m.group(1)
        except OSError:
            continue
    return ''


def distro():
    info = {'id': '', 'version': '', 'family': '', 'pretty': ''}
    try:
        with open('/etc/os-release', 'r', encoding='utf-8', errors='replace') as f:
            data = {}
            for line in f:
                if '=' in line:
                    k, v = line.strip().split('=', 1)
                    data[k] = v.strip('"')
        info['id'] = data.get('ID', '')
        info['version'] = data.get('VERSION_ID', '')
        info['pretty'] = data.get('PRETTY_NAME', '')
    except OSError:
        pass
    ids = (info['id'] + ' ' + info.get('version', ''))
    if info['id'] in ('debian', 'ubuntu') or 'debian' in ids:
        info['family'] = 'apt'
    elif info['id'] in ('centos', 'rhel', 'rocky', 'almalinux', 'fedora', 'openeuler', 'anolis'):
        info['family'] = 'dnf' if _has('dnf') else 'yum'
    else:
        info['family'] = 'apt' if _has('apt-get') else ('dnf' if _has('dnf') else ('yum' if _has('yum') else ''))
    return info


def _has(cmd):
    for p in os.environ.get('PATH', '/usr/bin:/bin:/usr/sbin:/sbin').split(':'):
        if os.path.isfile(os.path.join(p, cmd)):
            return True
    return False


def host_info():
    info = {'cpu': os.cpu_count() or 0, 'mem': 0, 'mem_total': 0, 'disk_free': 0,
            'disk_total': 0, 'distro': distro(), 'kernel': ''}
    try:
        with open('/proc/meminfo', 'r') as f:
            for line in f:
                if line.startswith('MemTotal:'):
                    info['mem_total'] = int(line.split()[1]) * 1024
                elif line.startswith('MemAvailable:'):
                    info['mem'] = int(line.split()[1]) * 1024
    except OSError:
        pass
    try:
        st = os.statvfs('/www' if os.path.isdir('/www') else '/')
        info['disk_free'] = st.f_bavail * st.f_frsize
        info['disk_total'] = st.f_blocks * st.f_frsize
    except OSError:
        pass
    try:
        info['kernel'] = os.uname().release
    except Exception:
        pass
    return info