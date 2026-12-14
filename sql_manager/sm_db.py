# -*- coding: utf-8 -*-
"""数据库、表与只读 SQL 查询。"""

import os
import re

import sm_core as core

SYSTEM_DBS = ('mysql', 'information_schema', 'performance_schema', 'sys')
READONLY_STMT = re.compile(r'^\s*(SELECT|SHOW|EXPLAIN|DESC|DESCRIBE|WITH|USE|SET\s+SESSION|SET\s+@@SESSION)\b', re.I)
FORBIDDEN = re.compile(r'\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|RENAME|LOAD\s+DATA|INTO\s+OUTFILE|INTO\s+DUMPFILE|CALL|HANDLER|LOCK\s+TABLES|UNLOCK\s+TABLES|KILL)\b', re.I)


class DbMixin(object):

    def db_list(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        sql = ("SELECT t.TABLE_SCHEMA AS dbname, COUNT(*) AS tbl_count, "
               "       COALESCE(SUM(t.DATA_LENGTH),0) AS data_size, "
               "       COALESCE(SUM(t.INDEX_LENGTH),0) AS index_size, "
               "       COALESCE(SUM(t.DATA_LENGTH+t.INDEX_LENGTH),0) AS size_sum, "
               "       COALESCE(SUM(t.TABLE_ROWS),0) AS row_est, "
               "       MAX(UNIX_TIMESTAMP(t.UPDATE_TIME)) AS last_updated "
               "  FROM information_schema.TABLES t "
               " WHERE t.TABLE_TYPE='BASE TABLE' OR t.TABLE_TYPE='VIEW' "
               " GROUP BY t.TABLE_SCHEMA")
        try:
            rows, _ = core.db_query(ver, sql, timeout=10)
            stats = {r['dbname']: r for r in rows}
            chars, _ = core.db_query(ver, 'SELECT SCHEMA_NAME, DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA', timeout=8)
            engines, _ = core.db_query(ver, ("SELECT TABLE_SCHEMA AS dbname, ENGINE, COUNT(*) AS c FROM information_schema.TABLES "
                                            "WHERE TABLE_SCHEMA NOT IN ('mysql','information_schema','performance_schema','sys') "
                                            "GROUP BY TABLE_SCHEMA, ENGINE"), timeout=8)
        except Exception as e:
            return self._err('读取数据库列表失败：%s' % e)
        engine_map = {}
        for r in engines:
            engine_map.setdefault(r['dbname'], []).append((r.get('ENGINE') or '', int(r.get('c') or 0)))
        out, total = [], 0
        for r in chars:
            name = r['SCHEMA_NAME']
            st = stats.get(name) or {}
            size = int(st.get('size_sum') or 0)
            total += size
            eng = engine_map.get(name) or []
            engine = max(eng, key=lambda x: x[1])[0] if eng else ('InnoDB' if name in SYSTEM_DBS else '')
            out.append({'name': name,
                        'charset': r.get('DEFAULT_CHARACTER_SET_NAME') or '',
                        'collation': r.get('DEFAULT_COLLATION_NAME') or '',
                        'tables': int(st.get('tbl_count') or 0),
                        'rows': int(st.get('row_est') or 0),
                        'size': size,
                        'data_size': int(st.get('data_size') or 0),
                        'index_size': int(st.get('index_size') or 0),
                        'engine': engine,
                        'system': name in SYSTEM_DBS,
                        'last_updated': st.get('last_updated') or ''})
        out.sort(key=lambda x: (-(x['size']), x['name']))
        return self._ok({'databases': out, 'total_size': total, 'count': len(out)})

    def _check_db_name(self, name):
        if not core.IDENT_RE.match(str(name or '')):
            raise ValueError('库名不合法：只允许字母数字下划线，最长 64')
        return str(name)

    def db_create(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        try:
            name = self._check_db_name(self._arg(args, 'name', ''))
        except ValueError as e:
            return self._err(str(e))
        charset = str(self._arg(args, 'charset', 'utf8mb4') or 'utf8mb4')
        collation = str(self._arg(args, 'collation', '') or '')
        if not re.match(r'^[a-z0-9_]{2,32}$', charset):
            return self._err('字符集不合法')
        if collation and not re.match(r'^[A-Za-z0-9_]{2,64}$', collation):
            return self._err('排序规则不合法')
        sql = 'CREATE DATABASE IF NOT EXISTS %s CHARACTER SET %s' % (core.qi(name), charset)
        if collation:
            sql += ' COLLATE ' + collation
        try:
            core.db_exec(ver, sql, timeout=15)
        except Exception as e:
            return self._err('建库失败：%s' % e)
        core.audit('db_create', {'ver': ver, 'name': name, 'charset': charset, 'collation': collation})
        return self._ok({'name': name, 'charset': charset, 'collation': collation},
                        '已创建 %s' % name)

    def db_drop(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        try:
            name = self._check_db_name(self._arg(args, 'name', ''))
        except ValueError as e:
            return self._err(str(e))
        if name in SYSTEM_DBS:
            return self._err('系统库 %s 禁止删除' % name)
        if str(self._arg(args, 'confirm', '') or '') != name:
            return self._err('危险操作：请把库名 %s 填入 confirm 后再提交' % name)
        try:
            core.db_exec(ver, 'DROP DATABASE %s' % core.qi(name), timeout=60)
        except Exception as e:
            return self._err('删库失败：%s' % e)
        core.audit('db_drop', {'ver': ver, 'name': name})
        return self._ok({'name': name}, '已删除数据库 %s' % name)

    def _tables_sql(self, db, where_q='', order='size', page=1, limit=100):
        q = """SELECT t.TABLE_NAME AS name, t.ENGINE AS engine, t.TABLE_ROWS AS row_est,
                      t.DATA_LENGTH AS data_size, t.INDEX_LENGTH AS index_size,
                      (t.DATA_LENGTH + t.INDEX_LENGTH) AS size_sum,
                      UNIX_TIMESTAMP(t.CREATE_TIME) AS created,
                      UNIX_TIMESTAMP(t.UPDATE_TIME) AS updated,
                      t.TABLE_COLLATION AS collation, t.TABLE_COMMENT AS tbl_comment
                 FROM information_schema.TABLES t
                WHERE t.TABLE_SCHEMA = %s"""
        params = [db]
        if where_q:
            q += ' AND t.TABLE_NAME LIKE %s'
            params.append('%' + where_q + '%')
        q += ' ORDER BY ' + ('size_sum DESC' if order == 'size' else 'name ASC')
        q += ' LIMIT %d OFFSET %d' % (int(limit), max(0, (int(page) - 1) * int(limit)))
        return q, params

    def db_detail(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        try:
            db = self._check_db_name(self._arg(args, 'db', ''))
        except ValueError as e:
            return self._err(str(e))
        try:
            meta, _ = core.db_query(ver, 'SELECT SCHEMA_NAME, DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=%s', params=(db,), timeout=8)
        except Exception as e:
            return self._err('读取库信息失败：%s' % e)
        if not meta:
            return self._err('数据库不存在：%s' % db)
        sql, params = self._tables_sql(db, '', 'size', 1, 500)
        try:
            tables, _ = core.db_query(ver, sql, params=params, timeout=15)
        except Exception as e:
            return self._err('读取表列表失败：%s' % e)
        tables = [self._table_row(t) for t in tables]
        total = sum(int(t.get('size') or 0) for t in tables)
        engines = {}
        for t in tables:
            engines[t['engine'] or 'unknown'] = engines.get(t['engine'] or 'unknown', 0) + 1
        return self._ok({'db': db,
                         'charset': meta[0].get('DEFAULT_CHARACTER_SET_NAME'),
                         'collation': meta[0].get('DEFAULT_COLLATION_NAME'),
                         'tables': tables, 'total': len(tables), 'total_size': total,
                         'engines': engines})

    @staticmethod
    def _table_row(row):
        """把 information_schema 的别名与类型整理成前端契约（时间一律 unix 秒）。"""
        out = dict(row)
        out['rows'] = int(out.pop('row_est', 0) or 0)
        out['size'] = int(out.pop('size_sum', 0) or 0)
        out['comment'] = out.pop('tbl_comment', '')
        for key in ('created', 'updated'):
            try:
                out[key] = int(out.get(key) or 0)
            except (TypeError, ValueError):
                out[key] = 0
        return out

    def tables_list(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        try:
            db = self._check_db_name(self._arg(args, 'db', ''))
        except ValueError as e:
            return self._err(str(e))
        q = str(self._arg(args, 'q', '') or '').strip()
        page = self._int(args, 'page', 1, 1)
        limit = self._int(args, 'limit', 100, 10, 500)
        sql, params = self._tables_sql(db, q, 'size', page, limit)
        try:
            tables, _ = core.db_query(ver, sql, params=params, timeout=12)
            cnt, _ = core.db_query(ver, 'SELECT COUNT(*) c FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s', params=(db,), timeout=8)
        except Exception as e:
            return self._err('读取表列表失败：%s' % e)
        tables = [self._table_row(t) for t in tables]
        return self._ok({'tables': tables, 'total': int((cnt[0] or {}).get('c') or 0) if cnt else 0,
                         'page': page, 'page_size': limit})

    def table_action(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        try:
            db = self._check_db_name(self._arg(args, 'db', ''))
            table = self._check_db_name(self._arg(args, 'table', ''))
        except ValueError as e:
            return self._err(str(e))
        # 同 service_action：避免与面板路由参数 action 撞名，优先读 do/op
        action = str(self._arg(args, 'do', '') or self._arg(args, 'op', '')
                     or self._arg(args, 'action', '') or '').strip().upper()
        allowed = {'OPTIMIZE', 'ANALYZE', 'CHECK', 'REPAIR', 'TRUNCATE', 'DROP'}
        if action not in allowed:
            return self._err('不支持的表操作：%s' % action)
        if action in ('TRUNCATE', 'DROP') and str(self._arg(args, 'confirm', '') or '') != table:
            return self._err('危险操作：请把表名填入 confirm 后再提交')
        sql = '%s TABLE %s.%s' % (action, core.qi(db), core.qi(table))
        try:
            rows, _ = core.db_query(ver, sql, timeout=120)
        except Exception as e:
            try:
                core.db_exec(ver, sql, timeout=120)
                rows = []
            except Exception as e2:
                return self._err('%s 失败：%s' % (action, e2))
        output = ''
        if rows:
            parts = []
            for r in rows:
                if isinstance(r, dict):
                    parts.append(' '.join('%s=%s' % (k, v) for k, v in r.items() if v not in (None, '')))
            output = '\n'.join(parts)[:2000]
        core.audit('table_action', {'ver': ver, 'db': db, 'table': table, 'action': action})
        return self._ok({'action': action, 'table': table, 'db': db, 'output': output},
                        '%s 完成' % action)

    def sql_query(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        sql = str(self._arg(args, 'sql', '') or '').strip()
        if not sql:
            return self._err('SQL 不能为空')
        if len(sql) > 20000:
            return self._err('SQL 过长（上限 20000 字符）')
        if ';' in sql.rstrip(';'):
            return self._err('只允许单条语句')
        sql = sql.rstrip(';').strip()
        if not READONLY_STMT.match(sql):
            return self._err('查询台只允许 SELECT/SHOW/EXPLAIN/DESC/WITH 语句；写操作请用专门的库表功能')
        if FORBIDDEN.search(sql):
            return self._err('语句包含不允许的关键字（写操作请在库/表页面执行）')
        db = str(self._arg(args, 'db', '') or '').strip()
        try:
            if db:
                db = self._check_db_name(db)
            elif not re.match(r'^(SHOW|EXPLAIN|DESC|DESCRIBE)\b', sql, re.I):
                return self._err('请先选择数据库')
        except ValueError as e:
            return self._err(str(e))
        limit = self._int(args, 'limit', 200, 1, 1000)
        import time as _t
        started = _t.time()
        try:
            con = core.db_conn(ver, db=db or None, timeout=15)
            try:
                with con.cursor() as cur:
                    cur.execute(sql)
                    columns = [d[0] for d in (cur.description or [])]
                    rows = cur.fetchmany(limit + 1) if cur.description else []
            finally:
                con.close()
        except Exception as e:
            return self._err('执行失败：%s' % e)
        elapsed = int((_t.time() - started) * 1000)
        truncated = len(rows) > limit
        rows = rows[:limit]
        out_rows = []
        for row in rows:
            out_rows.append([self._cell(col, row) for col in columns] if isinstance(row, dict)
                            else [self._cell_from_tuple(v) for v in row])
        return self._ok({'columns': columns, 'rows': out_rows, 'row_count': len(out_rows),
                         'elapsed_ms': elapsed, 'truncated': truncated, 'statement': sql[:2000]})

    @staticmethod
    def _cell(col, row):
        val = row.get(col) if isinstance(row, dict) else None
        return DbMixin._cell_from_tuple(val)

    @staticmethod
    def _cell_from_tuple(val):
        if val is None:
            return None
        if isinstance(val, bytes):
            try:
                return val.decode('utf-8', 'replace')[:2000]
            except Exception:
                return repr(val[:64])
        if isinstance(val, (int, float)):
            return val
        txt = str(val)
        return txt[:4000]

    def db_charsets(self, args):
        data = {'charsets': [], 'collations': []}
        data['charsets'] = [
            {'name': 'utf8mb4', 'default_collation': 'utf8mb4_0900_ai_ci', 'maxlen': 4},
            {'name': 'utf8mb3', 'default_collation': 'utf8mb3_general_ci', 'maxlen': 3},
            {'name': 'latin1', 'default_collation': 'latin1_swedish_ci', 'maxlen': 1},
        ]
        data['collations'] = [
            {'name': 'utf8mb4_0900_ai_ci', 'charset': 'utf8mb4', 'is_default': True},
            {'name': 'utf8mb4_general_ci', 'charset': 'utf8mb4', 'is_default': False},
            {'name': 'utf8mb4_unicode_ci', 'charset': 'utf8mb4', 'is_default': False},
        ]
        ver = self._ver(args)
        if core.mysql_installed():
            try:
                rows, _ = core.db_query(ver, 'SHOW CHARACTER SET', timeout=8)
                data['charsets'] = [{'name': r['Charset'], 'default_collation': r['Default collation'],
                                     'maxlen': int(r['Maxlen'] or 1)} for r in rows]
                rows, _ = core.db_query(ver, 'SHOW COLLATION', timeout=8)
                data['collations'] = [{'name': r['Collation'], 'charset': r['Charset'],
                                       'is_default': str(r.get('Default') or '').upper() == 'YES'}
                                      for r in rows]
            except Exception:
                pass
        return self._ok(data)