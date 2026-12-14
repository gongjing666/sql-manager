# -*- coding: utf-8 -*-
"""MySQL 用户与权限管理。"""

import re

import sm_core as core

HOST_RE = re.compile(r'^[A-Za-z0-9_.:%\-]{1,255}$')
DB_GRANT_PRIVS = ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX',
                  'REFERENCES', 'CREATE VIEW', 'SHOW VIEW', 'TRIGGER', 'CREATE ROUTINE',
                  'ALTER ROUTINE', 'EXECUTE', 'EVENT', 'CREATE TEMPORARY TABLES', 'LOCK TABLES',
                  'GRANT OPTION')
GLOBAL_PRIVS = ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'RELOAD', 'PROCESS',
                'FILE', 'REFERENCES', 'INDEX', 'ALTER', 'SHOW DATABASES', 'CREATE TEMPORARY TABLES',
                'LOCK TABLES', 'EXECUTE', 'REPLICATION SLAVE', 'REPLICATION CLIENT',
                'CREATE VIEW', 'SHOW VIEW', 'CREATE ROUTINE', 'ALTER ROUTINE', 'CREATE USER',
                'EVENT', 'TRIGGER', 'CREATE TABLESPACE', 'BACKUP_ADMIN',
                'SYSTEM_VARIABLES_ADMIN')


class UserMixin(object):

    def _user_args(self, args, need_password=False):
        user = str(self._arg(args, 'user', '') or '').strip()
        host = str(self._arg(args, 'host', '') or 'localhost').strip()
        if not core.USER_RE.match(user):
            return None, None, '用户名不合法（字母数字下划线点，最长 32）'
        if not HOST_RE.match(host):
            return None, None, '主机名不合法'
        return user, host, ''

    def _user_literal(self, user, host):
        return '%s@%s' % (core.qs(user), core.qs(host))

    def user_list(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        try:
            rows, _ = core.db_query(ver, 'SELECT *, UNIX_TIMESTAMP(password_last_changed) AS password_last_changed_ts FROM mysql.user', timeout=8)
        except Exception as e:
            return self._err('读取用户失败：%s' % e)
        db_counts = {}
        try:
            rows2, _ = core.db_query(ver, 'SELECT User, Host, COUNT(*) c FROM mysql.db GROUP BY User, Host', timeout=6)
            db_counts = {'%s@%s' % (r['User'], r['Host']): int(r['c']) for r in rows2}
        except Exception:
            pass
        out = []
        for r in rows:
            user = r.get('User') or ''
            host = r.get('Host') or ''
            key = '%s@%s' % (user, host)
            privs = []
            for k, v in r.items():
                if not k or not k.lower().endswith('_priv') or str(v).upper() != 'Y':
                    continue
                name = k[:-5].replace('_', ' ').upper()
                if name in GLOBAL_PRIVS or name.replace(' ', ' ') in GLOBAL_PRIVS:
                    privs.append(name)
            out.append({'user': user, 'host': host,
                        'plugin': r.get('plugin') or '',
                        'locked': str(r.get('account_locked') or '').upper() == 'Y',
                        'expired': str(r.get('password_expired') or '').upper() == 'Y',
                        'has_password': bool(r.get('authentication_string')),
                        'ssl_type': r.get('ssl_type') or '',
                        'is_root': user == 'root' and host in ('localhost', '127.0.0.1', '::1'),
                        'db_count': db_counts.get(key, 0),
                        'global_privs': privs,
                        'last_seen': int(r.get('password_last_changed_ts') or 0)})
        out.sort(key=lambda x: (0 if x['is_root'] else 1, x['user'], x['host']))
        return self._ok({'users': out, 'count': len(out)})

    def user_create(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        user, host, err = self._user_args(args)
        if err:
            return self._err(err)
        password = str(self._arg(args, 'password', '') or '')
        if len(password) < 8:
            return self._err('密码至少 8 位')
        plugin = str(self._arg(args, 'auth_plugin', 'caching_sha2_password') or 'caching_sha2_password')
        series = core.series_of(ver)
        allowed = ['caching_sha2_password', 'sha256_password']
        if core.ver_tuple(series) < core.ver_tuple('9.0'):
            allowed.append('mysql_native_password')
        if plugin not in allowed:
            return self._err('版本 %s 不支持认证插件 %s' % (ver, plugin))
        try:
            exists, _ = core.db_query(ver, 'SELECT 1 FROM mysql.user WHERE User=%s AND Host=%s',
                                      params=(user, host), timeout=6)
        except Exception as e:
            return self._err('校验用户失败：%s' % e)
        if exists:
            return self._err('用户 %s 已存在' % self._user_literal(user, host))
        sql = 'CREATE USER %s IDENTIFIED WITH %s BY %s' % (
            self._user_literal(user, host), plugin, core.qs(password))
        try:
            core.db_exec(ver, sql, timeout=15)
        except Exception as e:
            return self._err('创建用户失败：%s' % e)
        granted = []
        for grant in (self._arg(args, 'grants', []) or []):
            if not isinstance(grant, dict):
                continue
            db = str(grant.get('db') or '').strip()
            privs = [p for p in (grant.get('privs') or []) if p in DB_GRANT_PRIVS]
            if not db or not privs:
                continue
            try:
                self._grant(ver, user, host, db, privs)
                granted.append({'db': db, 'privs': privs})
            except Exception as e:
                granted.append({'db': db, 'error': str(e)[:200]})
        core.audit('user_create', {'ver': ver, 'user': user, 'host': host,
                                   'plugin': plugin, 'grants': granted})
        return self._ok({'user': user, 'host': host, 'plugin': plugin, 'grants': granted},
                        '已创建用户 %s' % self._user_literal(user, host))

    def _grant(self, ver, user, host, db, privs):
        priv_sql = ', '.join(p if p in DB_GRANT_PRIVS else 'SELECT' for p in privs)
        scope = '%s.*' % core.qi(db) if db not in ('*', '*.*') else '*.*'
        sql = 'GRANT %s ON %s TO %s' % (priv_sql, scope, self._user_literal(user, host))
        core.db_exec(ver, sql, timeout=15)
        return sql

    def user_drop(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        user, host, err = self._user_args(args)
        if err:
            return self._err(err)
        if user == 'root' and host in ('localhost', '127.0.0.1', '::1'):
            if str(self._arg(args, 'confirm', '') or '') != 'root':
                return self._err('危险操作：删除 root 账号需要 confirm=root')
        try:
            core.db_exec(ver, 'DROP USER %s' % self._user_literal(user, host), timeout=15)
        except Exception as e:
            return self._err('删除失败：%s' % e)
        core.audit('user_drop', {'ver': ver, 'user': user, 'host': host})
        return self._ok({'user': user, 'host': host}, '已删除用户')

    def user_password(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        user, host, err = self._user_args(args)
        if err:
            return self._err(err)
        password = str(self._arg(args, 'password', '') or '')
        if len(password) < 8:
            return self._err('密码至少 8 位')
        try:
            rows, _ = core.db_query(ver, 'SELECT plugin FROM mysql.user WHERE User=%s AND Host=%s',
                                    params=(user, host), timeout=6)
        except Exception as e:
            return self._err('读取用户失败：%s' % e)
        if not rows:
            return self._err('用户不存在')
        plugin = rows[0].get('plugin') or 'caching_sha2_password'
        sql = 'ALTER USER %s IDENTIFIED WITH %s BY %s' % (
            self._user_literal(user, host), plugin, core.qs(password))
        try:
            core.db_exec(ver, sql, timeout=15)
        except Exception as e:
            return self._err('改密失败：%s' % e)
        core.audit('user_password', {'ver': ver, 'user': user, 'host': host})
        return self._ok({'user': user, 'host': host, 'changed': True, 'plugin': plugin},
                        '密码已更新')

    def user_grants(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        user, host, err = self._user_args(args)
        if err:
            return self._err(err)
        try:
            rows, _ = core.db_query(ver, 'SHOW GRANTS FOR %s' % self._user_literal(user, host), timeout=8)
        except Exception as e:
            return self._err('读取权限失败：%s' % e)
        raw = [list(r.values())[0] for r in rows]
        global_privs, databases, others = [], [], []
        for line in raw:
            m = re.search(r'^GRANT (.+?) ON ([^ ]+) TO ', line, re.I)
            if not m:
                others.append(line)
                continue
            privs = [p.strip() for p in m.group(1).split(',')]
            scope = m.group(2)
            if scope == '*.*':
                global_privs = privs
            elif scope.endswith('.*'):
                name = scope[:-2].strip('`').replace('``', '`')
                databases.append({'db': name, 'privs': privs})
            else:
                others.append(line)
        return self._ok({'user': user, 'host': host, 'global': global_privs,
                         'databases': databases, 'tables': others, 'raw': raw})

    def user_grant(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        user, host, err = self._user_args(args)
        if err:
            return self._err(err)
        db = str(self._arg(args, 'db', '') or '').strip()
        if db in ('*', '*.*'):
            db = '*'
        elif db:
            try:
                db = self._check_db_name(db)
            except ValueError as e:
                return self._err(str(e))
        else:
            return self._err('请选择数据库（* 表示全局）')
        privs = [str(p).strip().upper() for p in (self._arg(args, 'privs', []) or [])]
        privs = [p for p in privs if p in DB_GRANT_PRIVS]
        if not privs:
            return self._err('请至少选择一个权限')
        try:
            self._grant(ver, user, host, db, privs)
        except Exception as e:
            return self._err('授权失败：%s' % e)
        core.audit('user_grant', {'ver': ver, 'user': user, 'host': host, 'db': db, 'privs': privs})
        return self._ok({'user': user, 'host': host, 'db': db, 'privs': privs}, '已授权')

    def user_revoke(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        user, host, err = self._user_args(args)
        if err:
            return self._err(err)
        db = str(self._arg(args, 'db', '') or '').strip()
        privs = [str(p).strip().upper() for p in (self._arg(args, 'privs', []) or [])]
        privs = [p for p in privs if p in DB_GRANT_PRIVS]
        if not privs:
            return self._err('请至少选择一个权限')
        if db in ('*', '*.*', ''):
            scope = '*.*'
        else:
            try:
                scope = '%s.*' % core.qi(self._check_db_name(db))
            except ValueError as e:
                return self._err(str(e))
        try:
            core.db_exec(ver, 'REVOKE %s ON %s FROM %s' % (
                ', '.join(privs), scope, self._user_literal(user, host)), timeout=15)
        except Exception as e:
            text = str(e)
            # 1141/1147：本来就没有这个授权。视为幂等成功，避免重复点击报错。
            if '1141' in text or '1147' in text or 'no such grant' in text.lower():
                core.audit('user_revoke_noop', {'ver': ver, 'user': user, 'host': host,
                                                'db': db, 'privs': privs})
                return self._ok({'user': user, 'host': host, 'db': db, 'privs': privs,
                                 'noop': True}, '这些权限本就没有授予，无需回收')
            return self._err('回收失败：%s' % e)
        core.audit('user_revoke', {'ver': ver, 'user': user, 'host': host,
                                   'db': db, 'privs': privs})
        return self._ok({'user': user, 'host': host, 'db': db, 'privs': privs}, '已回收权限')

    def user_lock(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        user, host, err = self._user_args(args)
        if err:
            return self._err(err)
        locked = self._flag(args, 'locked', True)
        sql = 'ALTER USER %s ACCOUNT %s' % (self._user_literal(user, host),
                                            'LOCK' if locked else 'UNLOCK')
        try:
            core.db_exec(ver, sql, timeout=10)
        except Exception as e:
            return self._err('操作失败：%s' % e)
        core.audit('user_lock', {'ver': ver, 'user': user, 'host': host, 'locked': locked})
        return self._ok({'user': user, 'host': host, 'locked': locked},
                        '账号已%s' % ('锁定' if locked else '解锁'))

    def privileges_catalog(self, args=None):
        data = core.load_data('privileges.json', {}) or {}
        ver = self._ver(args)
        series = core.series_of(ver) if ver else ''
        plugins = data.get('auth_plugins') or []
        if series:
            plugins = [p for p in plugins if series in (p.get('series') or [])]
        return self._ok({'privileges': data.get('privileges') or [],
                         'presets': data.get('presets') or [],
                         'hosts': data.get('hosts') or [],
                         'auth_plugins': plugins,
                         'db_privs': list(DB_GRANT_PRIVS),
                         'global_privs': list(GLOBAL_PRIVS)})