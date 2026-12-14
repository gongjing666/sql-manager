# -*- coding: utf-8 -*-
"""服务管理与 my.cnf 配置管理。"""

import os
import re
import json
import time
import shutil

import sm_core as core

TIME_FMT = '%Y%m%d-%H%M%S'


class SvcMixin(object):

    def _service_full(self, ver, rec, state):
        out = {'v': ver, 'running': bool(state['running']), 'pid': state.get('pid') or 0,
               'via': state.get('via') or 'pidfile', 'port': rec.get('port') or 0,
               'socket': rec.get('socket') or '',
               'socket_ready': bool(rec.get('socket') and os.path.exists(rec['socket'])),
               'datadir': rec.get('datadir') or '',
               'uptime': 0, 'full_version': '', 'connections': 0,
               'threads_running': 0, 'max_connections': 0,
               'unit': {'name': rec.get('unit') or '', 'enabled': False,
                        'exists': bool(rec.get('unit') and os.path.isfile(core.unit_path(rec)))}}
        unit = core.unit_path(rec) if rec.get('unit') else ''
        if unit and os.path.isfile(unit):
            code, out_s, _ = core.run_cmd(['systemctl', 'is-enabled', '%s.service' % rec.get('unit')], timeout=5)
            out['unit']['enabled'] = (out_s or '').strip() == 'enabled'
        if state['running']:
            try:
                rows, _ = core.db_query(ver, "SHOW GLOBAL STATUS WHERE Variable_name IN "
                                              "('Uptime','Threads_connected','Threads_running','Max_used_connections')",
                                        timeout=4)
                st = {r['Variable_name']: r['Value'] for r in rows}
                out['uptime'] = int(st.get('Uptime') or 0)
                out['connections'] = int(st.get('Threads_connected') or 0)
                out['threads_running'] = int(st.get('Threads_running') or 0)
                rows, _ = core.db_query(ver, 'SELECT VERSION() AS v', timeout=4)
                out['full_version'] = (rows[0]['v'] if rows else '') or ''
                rows, _ = core.db_query(ver, "SHOW VARIABLES LIKE 'max_connections'", timeout=4)
                if rows:
                    out['max_connections'] = int(rows[0]['Value'] or 0)
            except Exception as e:
                out['error'] = str(e)[:200]
        return out

    def service_status(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        rec = self._rec(ver)
        state = core.service_state(rec)
        return self._ok(self._service_full(ver, rec, state))

    def service_action(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        # 参数名注意：不能叫 action —— 面板框架用 get['action'] 做路由白名单校验
        # （BTPanel/__init__.py run_exec：if not get['action'] in defs -> ARGS_ERR），
        # POST body 里的 action 会覆盖路由参数，导致「指定参数无效!」。
        # 因此前端传 do；这里按 do -> act -> action 顺序兼容旧调用方。
        action = str(self._arg(args, 'do', '') or self._arg(args, 'act', '')
                      or self._arg(args, 'action', 'status') or 'status').strip()
        if action not in ('start', 'stop', 'restart', 'reload'):
            return self._err('不支持的操作：%s' % action)
        rec = self._rec(ver)
        if action == 'start':
            code, out = core.service_start(rec)
        elif action == 'stop':
            code, out = core.service_stop(rec)
        elif action == 'restart':
            code, out = core.service_restart(rec)
        else:
            code, out = 0, ''
            try:
                core.db_exec(ver, 'FLUSH PRIVILEGES')
                core.db_exec(ver, 'FLUSH TABLES')
                out = '已执行 FLUSH PRIVILEGES / FLUSH TABLES；my.cnf 的静态参数改动仍需重启生效。'
            except Exception as e:
                code, out = 1, '重载失败：%s' % e
        deadline = time.time() + 30
        state = core.service_state(rec)
        ready = False
        while action in ('start', 'restart') and time.time() < deadline:
            if state['running'] and core.db_ping(ver):
                ready = True
                break
            time.sleep(0.7)
            state = core.service_state(rec)
        core.audit('service_action', {'ver': ver, 'action': action, 'code': code})
        detail = self._service_full(ver, rec, state)
        detail['ready'] = ready or (action not in ('start', 'restart') and state['running'])
        msg = out.strip()[-400:] if out else ''
        if action in ('start', 'restart') and not state['running']:
            err = self._start_error(ver)
            return self._err('启动失败：%s' % (err or msg or '请查看错误日志'))
        if action == 'stop' and state['running']:
            return self._err('停止失败：%s' % (msg or '进程仍在运行'))
        tip = ''
        if action in ('start', 'restart') and not detail['ready']:
            tip = '（进程已起但尚未可连接，稍后刷新状态）'
        return self._ok({'v': ver, 'action': action, 'running': state['running'],
                         'ready': detail['ready'], 'output': msg, 'service': detail},
                        '操作完成' + tip)

    def _start_error(self, ver):
        rec = self._rec(ver)
        try:
            lines, _ = core.tail_lines(os.path.join(rec.get('datadir') or '', 'error.log'), 25)
            for line in reversed(lines):
                if 'ERROR' in line or 'error' in line:
                    return line.strip()[:300]
            return (lines[-1].strip()[:300] if lines else '')
        except Exception:
            return ''

    def processlist(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        try:
            rows, _ = core.db_query(ver, 'SHOW FULL PROCESSLIST', timeout=6)
        except Exception as e:
            return self._err('读取进程列表失败：%s' % e)
        out = []
        for r in rows:
            info = r.get('Info') or ''
            out.append({'id': r.get('Id'), 'user': r.get('User'), 'host': r.get('Host'),
                        'db': r.get('db') or '', 'command': r.get('Command'),
                        'time': int(r.get('Time') or 0), 'state': r.get('State') or '',
                        'info': (info[:500] if info else '')})
        out.sort(key=lambda x: -(x.get('time') or 0))
        return self._ok({'processes': out[:300], 'count': len(out)})

    def kill_process(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        pid = self._int(args, 'id', 0, 0)
        if not pid:
            return self._err('需要进程 id')
        try:
            core.db_exec(ver, 'KILL %d' % pid, timeout=6)
        except Exception as e:
            return self._err('终止失败：%s' % e)
        core.audit('kill_process', {'ver': ver, 'id': pid})
        return self._ok({'id': pid, 'killed': True}, '已终止连接 %d' % pid)


class CnfFile(object):
    '''行级 my.cnf 模型：保留注释、顺序与未知段落，改动只落在目标行。'''

    SECTION_RE = re.compile(r'^\s*\[([^\]]+)\]\s*$')
    KV_RE = re.compile(r'^(\s*)([A-Za-z0-9_][A-Za-z0-9_\-]*)(\s*=\s*)(.*)$')

    def __init__(self, text=''):
        self.lines = text.splitlines() if text else []

    def render(self):
        return '\n'.join(self.lines) + ('\n' if self.lines else '')

    def blocks(self):
        '''返回 [{section, entries:[{key,value,line,comment}], line}] 与全局头部行。'''
        out = []
        head = {'section': '', 'line': 0, 'entries': []}
        current = head
        out.append(current)
        for idx, raw in enumerate(self.lines):
            m = self.SECTION_RE.match(raw)
            if m:
                if current is head and not current['entries'] and current['line'] == 0:
                    out.remove(current)
                current = {'section': '[' + m.group(1) + ']', 'line': idx + 1, 'entries': []}
                out.append(current)
                continue
            km = self.KV_RE.match(raw)
            if km:
                current['entries'].append({'key': km.group(2), 'value': km.group(4).strip(),
                                           'line': idx + 1,
                                           'comment': raw.lstrip().startswith('#')})
        return out

    def get(self, section, key):
        for block in self.blocks():
            if block['section'] != section:
                continue
            for entry in block['entries']:
                if entry['key'] == key:
                    return entry['value']
        return None

    def _section_range(self, section):
        '''返回 (start_idx, end_idx)：段落头到下一个段落头之前。'''
        start = None
        for idx, raw in enumerate(self.lines):
            m = self.SECTION_RE.match(raw)
            if not m:
                continue
            name = '[' + m.group(1) + ']'
            if start is None and name == section:
                start = idx
            elif start is not None:
                return start, idx
        if start is not None:
            return start, len(self.lines)
        return None, None

    def set(self, section, key, value, remove=False):
        '''设置/删除某段某键。返回 'updated' | 'removed' | 'added' | 'absent'。

        参数名按 MySQL 规则做等价匹配（bind_address 与 bind-address 视为同一个），
        命中已有行时沿用原行拼写，避免同一参数出现两种写法。
        '''
        canon = lambda k: str(k or '').strip().lower().replace('_', '-')
        for idx, raw in enumerate(self.lines):
            km = self.KV_RE.match(raw)
            if not km or canon(km.group(2)) != canon(key):
                continue
            in_section = False
            for j in range(idx - 1, -1, -1):
                sm = self.SECTION_RE.match(self.lines[j])
                if sm:
                    in_section = ('[' + sm.group(1) + ']') == section
                    break
            if not in_section:
                continue
            if remove:
                del self.lines[idx]
                return 'removed'
            indent = km.group(1) or ''
            self.lines[idx] = '%s%s = %s' % (indent, km.group(2), value)
            return 'updated'
        if remove:
            return 'absent'
        start, end = self._section_range(section)
        line = '%s = %s' % (key, value)
        if start is None:
            if self.lines and self.lines[-1].strip():
                self.lines.append('')
            self.lines.append(section)
            self.lines.append(line)
        else:
            insert_at = end
            while insert_at > start + 1 and not self.lines[insert_at - 1].strip():
                insert_at -= 1
            self.lines.insert(insert_at, line)
        return 'added'


class ConfigMixin(object):

    @staticmethod
    def _own_for_mysql(path, mode=0o640):
        '''my.cnf 必须让 mysql 用户可读：面板以 root 写文件后要修回属主。

        踩坑记录：os.replace 后新文件的属主是写文件的进程（root），
        mysqld 以 mysql 用户启动会报 "Failed to open required defaults file"。
        '''
        try:
            os.chmod(path, mode)
        except OSError:
            pass
        try:
            import pwd
            info = pwd.getpwnam(core.MYSQL_USER)
            os.chown(path, info.pw_uid, info.pw_gid)
        except (KeyError, OSError, ImportError):
            try:
                os.chmod(path, 0o644)
            except OSError:
                pass

    def _cnf_path(self, ver):
        rec = self._rec(ver)
        return rec.get('cnf') or os.path.join(core.RUN_DIR, ver, 'my.cnf')

    def _cnf_load(self, ver):
        path = self._cnf_path(ver)
        text = ''
        if os.path.isfile(path):
            with open(path, 'r', encoding='utf-8', errors='replace') as f:
                text = f.read()
        return path, CnfFile(text), text

    def cnf_get(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        path, cnf, _ = self._cnf_load(ver)
        # 契约（docs/API.md）：sections 是「段名 -> 条目数组」的对象，order 给顺序；
        # blocks 保留带 line 的有序数组，供需要原始行号的调用方使用。
        kb = self._kb_all()
        sections = {}
        order = []
        blocks = []
        includes = []
        for block in cnf.blocks():
            if not block['section'] and not block['entries']:
                continue
            for entry in block['entries']:
                entry['known'] = entry['key'] in kb
                if entry['key'] in ('!include', '!includedir'):
                    includes.append(entry['value'])
            blocks.append({'section': block['section'], 'line': block['line'],
                           'entries': block['entries']})
            if block['section']:
                sections[block['section']] = block['entries']
                order.append(block['section'])
        effective = {}
        if core.service_state(self._rec(ver))['running']:
            try:
                rows, _ = core.db_query(ver, 'SHOW GLOBAL VARIABLES', timeout=5)
                effective = {r['Variable_name']: r['Value'] for r in rows}
            except Exception:
                effective = {}
        return self._ok({'path': path, 'exists': os.path.isfile(path),
                         'sections': sections, 'order': order, 'blocks': blocks,
                         'includes': includes, 'effective': effective,
                         'effective_count': len(effective),
                         'mtime': int(os.path.getmtime(path)) if os.path.isfile(path) else 0,
                         'size': os.path.getsize(path) if os.path.isfile(path) else 0})

    def _kb_all(self):
        data = core.load_data('my_cnf_kb.json', {}) or {}
        return {k: v for k, v in data.items() if not k.startswith('_')}

    def cnf_kb(self, args):
        kb = self._kb_all()
        q = str(self._arg(args, 'q', '') or '').strip().lower()
        if q:
            kb = {k: v for k, v in kb.items()
                  if q in k.lower() or q in str(v.get('title', '')).lower()
                  or q in str(v.get('brief', '')).lower()}
        return self._ok({'vars': kb, 'count': len(kb)})

    # ---- 校验 ----
    SIZE_RE = re.compile(r'^(\d+)([KkMmGg])?$')

    def _validate_value(self, key, value, spec):
        '''返回 (ok, normalized_or_error)。'''
        value = str(value or '').strip()
        kind = (spec or {}).get('type') or 'str'
        if kind == 'bool':
            if value in ('0', '1', 'ON', 'OFF', 'on', 'off', 'TRUE', 'FALSE', 'true', 'false'):
                return True, value.upper() if value.upper() in ('ON', 'OFF', 'TRUE', 'FALSE') else value
            return False, '布尔值只能是 0/1/ON/OFF'
        if kind == 'size':
            m = self.SIZE_RE.match(value)
            if not m:
                return False, '大小格式不合法（示例：128M / 1G / 268435456）'
            import re as _re
            return True, value
        if kind == 'num':
            if not re.match(r'^-?\d+$', value):
                return False, '需要整数'
            rng = (spec or {}).get('range') or ''
            try:
                num = int(value)
            except ValueError:
                return False, '需要整数'
            if rng:
                lo, _, hi = rng.partition('-')
                if lo and num < int(lo):
                    return False, '不能小于 %s' % lo
                if hi and num > int(hi):
                    return False, '不能大于 %s' % hi
            return True, value
        if kind == 'enum':
            options = (spec or {}).get('options') or []
            if options and value not in options:
                return False, '只能是：%s' % ' / '.join(options)
            return True, value
        if '\n' in value or '\r' in value:
            return False, '不能包含换行'
        return True, value

    def _snapshot(self, ver, note='auto'):
        path, _, text = self._cnf_load(ver)
        if not os.path.isfile(path):
            return None
        ts = time.strftime(TIME_FMT)
        folder = os.path.join(core.SNAP_DIR, ver)
        os.makedirs(folder, exist_ok=True)
        snap_id = '%s-%s' % (ts, re.sub(r'[^A-Za-z0-9_-]', '', note)[:24] or 'auto')
        target = os.path.join(folder, snap_id + '.cnf')
        shutil.copy2(path, target)
        meta = {'id': snap_id, 'file': target, 'created_at': int(time.time()),
                'note': note, 'size': os.path.getsize(target),
                'source_mtime': int(os.path.getmtime(path))}
        core.write_json(os.path.join(folder, snap_id + '.json'), meta)
        return meta

    def cnf_save(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        changes = self._arg(args, 'changes', [])
        if isinstance(changes, str):
            try:
                changes = json.loads(changes)
            except Exception:
                return self._err('changes 需要 JSON 数组')
        if not isinstance(changes, list) or not changes:
            return self._err('没有要保存的改动')
        kb = self._kb_all()
        path, cnf, old_text = self._cnf_load(ver)
        restart_required, reload_required, applied, errors = [], [], [], []
        for change in changes:
            if not isinstance(change, dict):
                errors.append('改动项格式错误')
                continue
            section = str(change.get('section') or '[mysqld]').strip()
            if not section.startswith('['):
                section = '[' + section + ']'
            key = str(change.get('key') or '').strip()
            if not re.match(r'^[A-Za-z0-9_][A-Za-z0-9_\-]{0,63}$', key):
                errors.append('变量名不合法：%s' % key)
                continue
            remove = bool(change.get('remove'))
            spec = kb.get(key) or {}
            if spec.get('readonly'):
                errors.append('%s 由插件托管，不能手改' % key)
                continue
            if remove:
                result = cnf.set(section, key, '', remove=True)
                if result != 'absent':
                    applied.append({'key': key, 'action': 'removed'})
                    restart_required.append(key)
                continue
            ok, value = self._validate_value(key, change.get('value'), spec)
            if not ok:
                errors.append('%s：%s' % (key, value))
                continue
            result = cnf.set(section, key, value)
            applied.append({'key': key, 'value': value, 'action': result})
            static_keys = ('innodb_buffer_pool_size', 'innodb_redo_log_capacity', 'log_bin',
                           'port', 'datadir', 'socket', 'innodb_flush_method',
                           'innodb_log_file_size', 'lower_case_table_names', 'basedir')
            (restart_required if key in static_keys else reload_required).append(key)
        if errors and not applied:
            return self._err('；'.join(errors[:6]))
        if applied:
            snap = self._snapshot(ver, 'pre-save')
            new_text = cnf.render()
            tmp = path + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                f.write(new_text)
            self._own_for_mysql(tmp)
            os.replace(tmp, path)
            self._own_for_mysql(path)
            core.audit('cnf_save', {'ver': ver, 'applied': applied,
                                    'snapshot': (snap or {}).get('id')})
        else:
            snap = None
        return self._ok({'path': path, 'applied': applied, 'errors': errors,
                         'snapshot': snap,
                         'restart_required': sorted(set(restart_required)),
                         'reload_required': sorted(set(reload_required)),
                         'restart_hint': '这些参数需要重启服务生效' if restart_required else ''},
                        '已保存 %d 项改动' % len(applied))

    # ---- 预设档 ----
    def cnf_profiles(self, args=None):
        folder = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'cnf_profiles')
        out = []
        if os.path.isdir(folder):
            for name in sorted(os.listdir(folder)):
                if not name.endswith('.json'):
                    continue
                data = core.read_json(os.path.join(folder, name), {})
                if data:
                    out.append(data)
        return self._ok({'profiles': out, 'count': len(out)})

    def cnf_apply_profile(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        pid = str(self._arg(args, 'profile', '') or '').strip()
        profiles = self.cnf_profiles({})['data']['profiles']
        profile = next((p for p in profiles if p.get('id') == pid), None)
        if not profile:
            return self._err('预设档不存在：%s' % pid)
        series = core.series_of(ver)
        items = dict(profile.get('items') or {})
        for key, value in (profile.get('series_items') or {}).items():
            if key == series or (key.endswith('+') and core.ver_tuple(series) >= core.ver_tuple(key[:-1])):
                items.update(value or {})
        changes = [{'section': '[mysqld]', 'key': k, 'value': v} for k, v in items.items()]
        for key in profile.get('drop') or []:
            changes.append({'section': '[mysqld]', 'key': key, 'remove': True})
        return self.cnf_save({'ver': ver, 'changes': changes, 'note': 'profile:' + pid})

    # ---- 体检 ----
    @staticmethod
    def _canon_key(key):
        '''参数名规范化：小写 + 下划线转连字符（MySQL 里 bind_address 与 bind-address 等价）。'''
        return str(key or '').strip().lower().replace('_', '-')

    def _cnf_spelling(self, ver):
        '''当前 my.cnf 里实际出现的参数拼写：canonical -> {key, section}。'''
        out = {}
        try:
            path, cnf, _ = self._cnf_load(ver)
            for block in cnf.blocks():
                for entry in block['entries']:
                    if entry.get('comment'):
                        continue
                    k = entry.get('key') or ''
                    if not k or k.startswith('!'):
                        continue
                    out.setdefault(self._canon_key(k),
                                   {'key': k, 'section': block['section'] or '[mysqld]'})
        except Exception:
            pass
        return out

    @staticmethod
    def _human_size(num):
        '''把裸字节数转成 MySQL 可读容量（38400M / 38G）。'''
        try:
            n = int(num)
        except (TypeError, ValueError):
            return str(num)
        if n < 1024 * 1024:
            return str(n)
        for unit in ('G', 'M'):
            step = 1024 ** (3 if unit == 'G' else 2)
            if n >= step:
                value = int(round(n / float(step)))
                return '%d%s' % (value, unit)
        return '%dK' % int(round(n / 1024.0))

    def _diag_fix(self, spelling, key, value, reason):
        '''生成建议修复项：key 对齐 my.cnf 里已有的真实拼写，容量值转人类可读。'''
        canon = self._canon_key(key)
        hit = spelling.get(canon)
        actual = (hit or {}).get('key') or key
        section = (hit or {}).get('section') or '[mysqld]'
        if canon.endswith(('-size', '-capacity', 'log-file-size')):
            value = self._human_size(value)
        return {'key': actual, 'value': value, 'reason': reason,
                'section': section, 'exists': bool(hit)}

    def cnf_diagnose(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        rec = self._rec(ver)
        running = core.service_state(rec)['running']
        checks = []
        penalty = 0

        def add(cid, title, level, detail, fix=None):
            nonlocal penalty
            checks.append({'id': cid, 'title': title, 'level': level,
                           'detail': detail, 'fix': fix})
            penalty += {'ok': 0, 'warn': 8, 'risk': 16}.get(level, 0)

        host = core.host_info()
        if not running:
            add('running', '服务状态', 'warn', '实例未运行，配置体检只能做静态检查',
                {'action': 'start'})
            return self._ok({'score': 60, 'checks': checks, 'running': False})
        try:
            rows, _ = core.db_query(ver, 'SHOW GLOBAL VARIABLES', timeout=6)
            v = {r['Variable_name']: r['Value'] for r in rows}
        except Exception as e:
            return self._err('读取运行参数失败：%s' % e)

        def num(key, default=0):
            try:
                return int(v.get(key) or default)
            except (TypeError, ValueError):
                return default

        bytes_total = host.get('mem_total') or 0
        bp = num('innodb_buffer_pool_size')
        if bytes_total and bp:
            ratio = bp * 100.0 / bytes_total
            if ratio < 20:
                add('bp', '缓冲池偏小', 'risk', 'innodb_buffer_pool_size 仅占物理内存 %.0f%%，物理读会很多' % ratio,
                    {'key': 'innodb_buffer_pool_size', 'value': str(int(bytes_total * 0.6)),
                     'reason': '建议给到物理内存的 60%'})
            elif ratio > 85:
                add('bp', '缓冲池过大', 'warn', '占物理内存 %.0f%%，可能挤占系统缓存' % ratio, None)
            else:
                add('bp', '缓冲池容量', 'ok', '占物理内存 %.0f%%，合理' % ratio)
        redo = num('innodb_redo_log_capacity') or (num('innodb_log_file_size') * num('innodb_log_files_in_group'))
        if bp and redo and redo * 100.0 / max(bp, 1) < 10:
            add('redo', 'Redo 日志偏小', 'warn', 'redo 容量不足缓冲池的 10%，高写入时易触发 checkpoint 抖动',
                {'key': 'innodb_redo_log_capacity', 'value': str(int(bp * 0.25)),
                 'reason': '建议为缓冲池的 25%'})
        else:
            add('redo', 'Redo 日志容量', 'ok', '容量充足')
        flush = str(v.get('innodb_flush_log_at_trx_commit') or '1')
        if flush != '1':
            add('flush', '持久性降低', 'warn', 'innodb_flush_log_at_trx_commit=%s，崩溃可能丢事务' % flush,
                {'key': 'innodb_flush_log_at_trx_commit', 'value': '1', 'reason': '金融级持久化要求为 1'})
        else:
            add('flush', '事务持久性', 'ok', '双一配置完整（flush=1）')
        maxc = num('max_connections', 151)
        try:
            rows, _ = core.db_query(ver, "SHOW STATUS LIKE 'Max_used_connections'", timeout=4)
            used = int(rows[0]['Value']) if rows else 0
        except Exception:
            used = 0
        if maxc and used * 100.0 / maxc >= 80:
            add('conns', '连接数接近上限', 'risk', '历史峰值 %d / 上限 %d' % (used, maxc),
                {'key': 'max_connections', 'value': str(max(500, int(used * 1.5))),
                 'reason': '按峰值 1.5 倍预留'})
        else:
            add('conns', '连接数余量', 'ok', '峰值 %d / 上限 %d' % (used, maxc))
        if str(v.get('slow_query_log')).upper() not in ('ON', '1'):
            add('slow', '慢查询日志未开启', 'risk', '无法定位慢语句',
                {'key': 'slow_query_log', 'value': '1', 'reason': '生产环境建议开启'})
        else:
            add('slow', '慢查询日志', 'ok', '已开启，阈值 %ss' % v.get('long_query_time'))
        charset = str(v.get('character_set_server') or '')
        if charset not in ('utf8mb4',):
            add('charset', '字符集非 utf8mb4', 'risk', '当前 %s，emoji 与 4 字节字符会报错' % charset,
                {'key': 'character_set_server', 'value': 'utf8mb4', 'reason': '统一 utf8mb4'})
        else:
            add('charset', '字符集', 'ok', 'utf8mb4')
        bind = str(v.get('bind_address') or '')
        if bind in ('*', '0.0.0.0', '::'):
            add('bind', '监听全部地址', 'warn', 'bind_address=%s，若无需外部访问建议收紧到 127.0.0.1' % bind,
                {'key': 'bind_address', 'value': '127.0.0.1', 'reason': '减少攻击面'})
        else:
            add('bind', '监听地址', 'ok', bind)
        if str(v.get('performance_schema')).upper() in ('OFF', '0'):
            add('ps', 'performance_schema 关闭', 'warn', '监控与锁诊断不可用',
                {'key': 'performance_schema', 'value': '1', 'reason': '诊断依赖'})
        wait = num('wait_timeout', 28800)
        if wait > 3600:
            add('wait', '空闲连接超时过长', 'warn', 'wait_timeout=%ds 会长期占用连接' % wait,
                {'key': 'wait_timeout', 'value': '900', 'reason': 'Web 应用建议 600~1800'})
        if num('tmp_table_size') < 16 * 1024 * 1024:
            add('tmp', '内存临时表偏小', 'warn', 'tmp_table_size 偏小会产生磁盘临时表',
                {'key': 'tmp_table_size', 'value': str(64 * 1024 * 1024), 'reason': '建议 64M'})
        # 建议项对齐 my.cnf 里已有的真实拼写（bind_address -> bind-address），
        # 并把裸字节数转成可读容量，避免前端「填入」时新增出重复/冲突的参数行。
        spelling = self._cnf_spelling(ver)
        for check in checks:
            fix = check.get('fix')
            if isinstance(fix, dict) and fix.get('key'):
                check['fix'] = self._diag_fix(spelling, fix['key'], fix.get('value'), fix.get('reason'))
        score = max(0, min(100, 100 - penalty))
        return self._ok({'score': score, 'checks': checks, 'running': True,
                         'level': 'ok' if score >= 85 else ('warn' if score >= 60 else 'risk')})

    def cnf_snapshots(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        folder = os.path.join(core.SNAP_DIR, ver)
        out = []
        if os.path.isdir(folder):
            for name in sorted(os.listdir(folder), reverse=True):
                if not name.endswith('.json'):
                    continue
                meta = core.read_json(os.path.join(folder, name), {})
                if meta:
                    out.append(meta)
        return self._ok({'snapshots': out[:50], 'count': len(out), 'dir': folder})

    def cnf_restore(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        snap_id = str(self._arg(args, 'id', '') or '').strip()
        if not re.match(r'^[0-9]{8}-[0-9]{6}-[A-Za-z0-9_-]{0,32}$', snap_id):
            return self._err('快照 id 不合法')
        meta = core.read_json(os.path.join(core.SNAP_DIR, ver, snap_id + '.json'), None)
        if not meta or not os.path.isfile(meta.get('file') or ''):
            return self._err('快照不存在')
        path = self._cnf_path(ver)
        current = self._snapshot(ver, 'pre-restore')
        shutil.copy2(meta['file'], path)
        self._own_for_mysql(path)
        core.audit('cnf_restore', {'ver': ver, 'id': snap_id})
        return self._ok({'restored': snap_id, 'snapshot': current},
                        '已回滚到 %s，重启服务后生效' % snap_id)

    def runtime_vars(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        q = str(self._arg(args, 'q', '') or '').strip().lower()
        limit = self._int(args, 'limit', 300, 10, 2000)
        try:
            rows, _ = core.db_query(ver, 'SHOW GLOBAL VARIABLES', timeout=6)
        except Exception as e:
            return self._err('读取运行参数失败：%s' % e)
        out = {}
        for r in rows:
            name = r['Variable_name']
            if q and q not in name.lower():
                continue
            out[name] = r['Value']
            if len(out) >= limit:
                break
        return self._ok({'vars': out, 'count': len(out)})

    def runtime_set(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        key = str(self._arg(args, 'key', '') or '').strip()
        value = str(self._arg(args, 'value', '') or '').strip()
        if not re.match(r'^[A-Za-z0-9_]{1,64}$', key):
            return self._err('变量名不合法')
        kb = self._kb_all()
        ok, norm = self._validate_value(key, value, kb.get(key) or {})
        if not ok:
            return self._err(norm)
        try:
            rows, _ = core.db_query(ver, 'SHOW GLOBAL VARIABLES LIKE %s', params=(key,), timeout=4)
            old = rows[0]['Value'] if rows else ''
        except Exception:
            old = ''
        safe_value = norm if re.match(r'^-?[0-9A-Za-z_.,:/+-]+$', str(norm)) else None
        try:
            if safe_value is not None:
                core.db_exec(ver, 'SET GLOBAL %s = %s' % (key, safe_value), timeout=6)
            else:
                core.db_exec(ver, 'SET GLOBAL %s = %%s' % key, params=(norm,), timeout=6)
        except Exception as e:
            return self._err('设置失败：%s（部分参数只读或需重启）' % e)
        core.audit('runtime_set', {'ver': ver, 'key': key, 'old': old, 'value': norm})
        return self._ok({'key': key, 'old': old, 'value': norm},
                        '已临时生效（重启后回到 my.cnf 的值）')