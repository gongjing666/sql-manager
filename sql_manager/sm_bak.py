# -*- coding: utf-8 -*-
"""备份、恢复、备份计划。"""

import os
import re
import json
import time

import sm_core as core

CRON_RE = re.compile(r'^[0-9*/,\- ]{9,64}$')


class BackupMixin(object):

    def _backup_dir(self, ver):
        return os.path.join(core.BACKUP_DIR, ver)

    def _backup_meta(self, ver, name):
        path = os.path.join(self._backup_dir(ver), name + '.json')
        return core.read_json(path, {}) or {}

    def _backup_files(self, ver):
        folder = self._backup_dir(ver)
        out = []
        if not os.path.isdir(folder):
            return out
        for name in os.listdir(folder):
            if name.endswith('.json') or name.startswith('.'):
                continue
            path = os.path.join(folder, name)
            if not os.path.isfile(path):
                continue
            st = os.stat(path)
            meta = self._backup_meta(ver, name)
            out.append({'file': name, 'path': path, 'size': st.st_size,
                        'created_at': meta.get('created_at') or int(st.st_mtime),
                        'type': meta.get('type') or ('logical' if '.sql' in name else 'physical'),
                        'databases': meta.get('databases') or [],
                        'tables': meta.get('tables') or 0,
                        'note': meta.get('note') or '',
                        'sha256': meta.get('sha256') or '',
                        'verified': bool(meta.get('verified')),
                        'age_hours': int((time.time() - (meta.get('created_at') or st.st_mtime)) / 3600)})
        out.sort(key=lambda x: x['created_at'], reverse=True)
        return out

    def backup_policy(self, args=None):
        data = core.load_data('backup_policy.json', {}) or {}
        host = core.host_info()
        limits = dict(data.get('limits') or {})
        # 前端备份页要显示「磁盘可用」，这里补实时值，避免再单独调一次 get_env
        limits['free_bytes'] = host.get('disk_free') or 0
        limits['total_bytes'] = host.get('disk_total') or 0
        limits['backup_dir'] = core.BACKUP_DIR
        limits['backup_dir_bytes'] = core.dir_size(core.BACKUP_DIR, 20000)
        data['limits'] = limits
        data['defaults'] = dict(data.get('defaults') or {})
        return self._ok(data)

    def backup_list(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        files = self._backup_files(ver)
        reg = self._reg()
        schedule = (reg.get('backups') or {}).get(ver) or {}
        return self._ok({'backups': files, 'count': len(files),
                         'total_size': sum(f['size'] for f in files),
                         'dir': self._backup_dir(ver), 'schedule': schedule})

    def backup_start(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        btype = str(self._arg(args, 'type', 'logical') or 'logical').strip()
        if btype not in ('logical', 'physical'):
            return self._err('备份类型只支持 logical / physical')
        databases = self._arg(args, 'databases', []) or []
        if isinstance(databases, str):
            databases = [d.strip() for d in databases.split(',') if d.strip()]
        clean = []
        for db in databases:
            try:
                clean.append(self._check_db_name(db))
            except ValueError as e:
                return self._err(str(e))
        running = core.service_state(self._rec(ver))['running']
        if not running:
            return self._err('实例未运行，无法备份')
        payload = {'ver': ver, 'type': btype, 'databases': clean,
                   'note': str(self._arg(args, 'note', '') or '')[:120],
                   'compress': self._flag(args, 'compress', True),
                   'lock_tables': self._flag(args, 'lock_tables', False)}
        label = '物理备份' if btype == 'physical' else '逻辑备份'
        try:
            job_id = core.new_job('backup', '%s MySQL %s' % (label, ver), payload,
                                  scope={'ver': ver}, script='sm_backup.py')
        except Exception as e:
            return self._err('启动备份失败：%s' % e)
        core.audit('backup_start', {'ver': ver, 'type': btype, 'databases': clean,
                                    'job_id': job_id})
        return self._ok({'job_id': job_id, 'type': btype}, '备份已开始')

    def backup_restore(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        name = str(self._arg(args, 'file', '') or '').strip()
        path = os.path.join(self._backup_dir(ver), os.path.basename(name))
        if not name or not os.path.isfile(path):
            return self._err('备份文件不存在')
        target_db = str(self._arg(args, 'target_db', '') or '').strip()
        if target_db:
            try:
                target_db = self._check_db_name(target_db)
            except ValueError as e:
                return self._err(str(e))
        drop_first = self._flag(args, 'drop_first', False)
        if drop_first and not target_db:
            return self._err('勾选覆盖时必须指定目标库')
        meta = self._backup_meta(ver, os.path.basename(name))
        payload = {'ver': ver, 'file': os.path.basename(name), 'path': path,
                   'target_db': target_db, 'drop_first': drop_first,
                   'type': meta.get('type') or ('logical' if '.sql' in name else 'physical')}
        try:
            job_id = core.new_job('restore', '恢复 MySQL %s 备份 %s' % (ver, os.path.basename(name)),
                                  payload, scope={'ver': ver}, script='sm_restore.py')
        except Exception as e:
            return self._err('启动恢复失败：%s' % e)
        core.audit('backup_restore', {'ver': ver, 'file': name, 'target_db': target_db,
                                      'job_id': job_id})
        return self._ok({'job_id': job_id}, '恢复已开始')

    def backup_delete(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        name = os.path.basename(str(self._arg(args, 'file', '') or ''))
        path = os.path.join(self._backup_dir(ver), name)
        if not name or not os.path.isfile(path):
            return self._err('备份文件不存在')
        # confirm 接受 '1' 或备份文件名本身（兼容不同前端写法）
        confirm = str(self._arg(args, 'confirm', '') or '').strip()
        if confirm not in ('1', 'true', 'yes', name):
            return self._err('危险操作：需要 confirm=1 或 confirm=<文件名> 确认删除')
        removed = []
        try:
            os.remove(path)
            removed.append(path)
            meta = path + '.json'
            if os.path.isfile(meta):
                os.remove(meta)
                removed.append(meta)
        except OSError as e:
            return self._err('删除失败：%s' % e)
        core.audit('backup_delete', {'ver': ver, 'file': name})
        return self._ok({'file': name, 'removed': removed}, '已删除备份')

    def backup_verify(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        name = os.path.basename(str(self._arg(args, 'file', '') or ''))
        path = os.path.join(self._backup_dir(ver), name)
        if not name or not os.path.isfile(path):
            return self._err('备份文件不存在')
        started = time.time()
        meta = self._backup_meta(ver, name)
        out = {'ok': True, 'size': os.path.getsize(path), 'tables': 0,
               'sha256': '', 'elapsed_ms': 0, 'error': '', 'method': ''}
        if name.endswith('.gz'):
            code, sout, serr = core.run_cmd(['gzip', '-t', path], timeout=30)
            out['method'] = 'gzip -t 完整性校验'
            if code != 0:
                out['ok'] = False
                out['error'] = (serr or 'gzip 校验失败')[-300:]
        else:
            out['method'] = 'SQL 结构抽样校验'
            try:
                with open(path, 'rb') as f:
                    head = f.read(4096)
                if not head or (b'-- MySQL dump' not in head and b'CREATE' not in head
                                and b'INSERT' not in head):
                    out['ok'] = False
                    out['error'] = '文件头不是有效的 SQL 备份'
            except OSError as e:
                out['ok'] = False
                out['error'] = str(e)
        if meta.get('sha256'):
            current = core.sha256_file(path)
            out['sha256'] = current
            if current != meta['sha256']:
                out['ok'] = False
                out['error'] = 'sha256 与备份记录不一致（文件可能被改动或损坏）'
        out['tables'] = int(meta.get('tables') or 0)
        out['databases'] = meta.get('databases') or []
        out['elapsed_ms'] = int((time.time() - started) * 1000)
        out['verified_at'] = int(time.time())
        if out['ok'] and meta:
            meta['verified'] = True
            meta['verified_at'] = out['verified_at']
            core.write_json(path + '.json', meta)
        return self._ok(out, '校验通过' if out['ok'] else '校验失败')

    # ---- 备份计划 ----
    def backup_schedule(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        reg = self._reg()
        current = ((reg.get('backups') or {}).get(ver) or {})
        writing = any(str(self._arg(args, k, '') or '').strip() for k in
                      ('enabled', 'cron', 'keep', 'type', 'databases'))
        if writing:
            bad = self._require_admin()
            if bad:
                return bad
            cron = str(self._arg(args, 'cron', current.get('cron') or '0 3 * * *') or '').strip()
            if not CRON_RE.match(cron):
                return self._err('cron 表达式不合法（5 段，如 0 3 * * *）')
            try:
                keep = int(str(self._arg(args, 'keep', current.get('keep') or 7)))
            except (TypeError, ValueError):
                return self._err('保留份数需要整数')
            keep = max(1, min(keep, 365))
            btype = str(self._arg(args, 'type', current.get('type') or 'logical') or 'logical')
            if btype not in ('logical', 'physical'):
                return self._err('备份类型只支持 logical / physical')
            databases = self._arg(args, 'databases', current.get('databases') or []) or []
            if isinstance(databases, str):
                databases = [d.strip() for d in databases.split(',') if d.strip()]
            enabled = self._flag(args, 'enabled', bool(current.get('enabled')))
            schedule = {'enabled': enabled, 'cron': cron, 'keep': keep, 'type': btype,
                        'databases': databases,
                        'updated_at': int(time.time())}

            def _save(r):
                r.setdefault('backups', {})[ver] = schedule
                return True
            core.update_registry(_save)
            applied = self._write_cron(ver, schedule)
            schedule['cron_file'] = applied
            schedule['last_run'] = current.get('last_run') or 0
            schedule['next_run'] = self._next_run(cron)
            core.audit('backup_schedule', {'ver': ver, 'schedule': schedule,
                                           'cron_file': applied})
            return self._ok({'schedule': schedule, 'cron_valid': True,
                             'cron_file': applied}, '备份计划已保存')
        current = dict(current)
        current.setdefault('enabled', False)
        current.setdefault('cron', '0 3 * * *')
        current.setdefault('keep', 7)
        current.setdefault('type', 'logical')
        current.setdefault('databases', [])
        current['next_run'] = self._next_run(current['cron']) if current['enabled'] else 0
        return self._ok({'schedule': current, 'cron_valid': True, 'cron_file': ''})

    def _write_cron(self, ver, schedule):
        '''写 /etc/cron.d 的一条计划，返回文件路径（cron 不可用时返回空）。'''
        if not (os.path.isdir('/etc/cron.d') and core._has('cron') is not None):
            if not os.path.isdir('/etc/cron.d'):
                return ''
        path = '/etc/cron.d/sql_manager_%s' % ver.replace('.', '_')
        try:
            if not schedule.get('enabled'):
                if os.path.isfile(path):
                    os.remove(path)
                return ''
            dbs = ','.join(schedule.get('databases') or [])
            py = core.PY if os.path.isfile(core.PY) else 'python3'
            script = os.path.join(core.PLUGIN_PATH, 'bin', 'sm_backup_cron.py')
            # 注意：插件目录在开发环境可能含空格，路径必须加引号（cron 用 /bin/sh 执行）
            line = '%s root "%s" "%s" --ver %s --type %s --databases %s --keep %s >> "%s" 2>&1' % (
                schedule.get('cron'), py, script, ver, schedule.get('type') or 'logical',
                dbs or 'all', int(schedule.get('keep') or 7),
                os.path.join(core.LOG_DIR, 'backup_cron.log'))
            with open(path, 'w', encoding='utf-8') as f:
                f.write('# generated by sql_manager plugin, do not edit\n')
                f.write(line + '\n')
            os.chmod(path, 0o644)
            return path
        except OSError as e:
            self._cron_error = str(e)
            return ''

    @staticmethod
    def _next_run(cron):
        try:
            parts = str(cron).split()
            if len(parts) < 5:
                return 0
            m, h = parts[0], parts[1]
            import datetime
            now = datetime.datetime.now()
            if m.isdigit() and h.isdigit():
                target = now.replace(hour=int(h) % 24, minute=int(m) % 60, second=0, microsecond=0)
                if target <= now:
                    target += datetime.timedelta(days=1)
                return int(target.timestamp())
        except Exception:
            pass
        return 0