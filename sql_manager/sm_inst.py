# -*- coding: utf-8 -*-
"""安装、版本矩阵、发布列表、依赖预检、卸载。"""

import os
import re
import json
import time
import shutil
import secrets
import string

import sm_core as core


class InstMixin(object):

    # ---------------------------------------------------------------- 版本矩阵
    def versions(self, args=None):
        rows = [self._version_row(rec) for rec in self._all_versions()]
        reg = self._reg()
        return self._ok({'versions': rows, 'count': len(rows),
                         'default': reg.get('default') or '',
                         'registry': {'schema': reg.get('schema'),
                                      'managed': len(reg.get('versions') or {})}})

    def version_detail(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        rec = self._rec(ver)
        meta = self._version_meta(ver)
        state = core.service_state(rec)
        detail = {'meta': dict(meta)}
        detail['meta'].update({
            'datadir': rec.get('datadir'), 'basedir': rec.get('basedir'),
            'socket': rec.get('socket'), 'port': rec.get('port'),
            'pid_file': rec.get('pid_file'), 'cnf': rec.get('cnf'),
            'charset': 'utf8mb4', 'tmpdir': '/tmp',
        })
        if state['running']:
            try:
                rows, _ = core.db_query(ver, 'SHOW VARIABLES WHERE Variable_name IN '
                                              "('version','version_comment','character_set_server',"
                                              "'collation_server','datadir','basedir','port','socket',"
                                              "'max_connections','innodb_buffer_pool_size','sql_mode',"
                                              "'log_error','slow_query_log_file','authentication_policy')",
                                        timeout=4)
                detail['runtime'] = {r['Variable_name']: r['Value'] for r in rows}
            except Exception as e:
                detail['runtime'] = {'_error': str(e)[:200]}
        cnf_path = rec.get('cnf') or ''
        lines = []
        if cnf_path and os.path.isfile(cnf_path):
            try:
                with open(cnf_path, 'r', encoding='utf-8', errors='replace') as f:
                    lines = f.read().splitlines()
            except OSError:
                lines = []
        manifest = core.read_json(os.path.join(core.BUILD_DIR, ver, 'manifest.json'), {})
        return self._ok({'v': ver, 'meta': detail['meta'], 'runtime': detail.get('runtime', {}),
                         'service': self._service_full(ver, rec, state),
                         'registry': rec, 'manifest': manifest,
                         'cnf': {'path': cnf_path, 'lines': lines},
                         'disk': {'basedir': core.dir_size(rec['basedir'], 20000),
                                  'datadir': core.dir_size(rec['datadir'], 40000)}})

    # ---------------------------------------------------------------- 发布列表
    def _releases_source(self):
        """内置数据（已逐项核实）+ 自动刷新缓存合并。

        刷新只能探测 cdn archives 路径；个别补丁（如 8.0.46）只在 Downloads 路径提供，
        因此不能直接用缓存覆盖内置数据，否则会丢条目。
        """
        bundled = self._releases_db() or {}
        cache = core.read_json(os.path.join(core.DB_DIR, 'releases_cache.json'), None)
        if not (isinstance(cache, dict) and cache.get('patches')):
            return bundled, False
        merged = {p.get('patch'): p for p in (bundled.get('patches') or []) if p.get('patch')}
        for patch in cache.get('patches') or []:
            key = patch.get('patch')
            if not key:
                continue
            base = merged.get(key) or {}
            item = dict(base)
            item.update({k: v for k, v in patch.items() if v not in (None, '', [])})
            merged[key] = item
        out = dict(bundled)
        out['patches'] = list(merged.values())
        out['fetched_at'] = cache.get('fetched_at') or bundled.get('fetched_at') or 0
        out['source'] = (bundled.get('source') or '') + ' + 自动刷新缓存'
        return out, True

    def releases(self, args=None):
        data, cached = self._releases_source()
        series_meta = core.load_data('release_series.json', {}) or {}
        grouped = {}
        for item in series_meta.get('items', []):
            grouped[item['series']] = {
                'series': item['series'], 'title': item.get('title'),
                'kind': item.get('kind'), 'lts': bool(item.get('lts')),
                'release_date': item.get('release_date'), 'eol': item.get('eol'),
                'support_end': item.get('support_end'), 'latest': item.get('latest'),
                'latest_binary': item.get('latest_binary'),
                'policy': item.get('policy'), 'recommended': bool(item.get('recommended')),
                # 版本线级别的「已停服」判据，与 versions[].is_eol 同名同义
                'is_eol': item.get('policy') == 'eol',
                'note': item.get('note'), 'patches': [],
            }
        for patch in data.get('patches') or []:
            series = patch.get('series') or core.series_of(patch.get('patch'))
            if series not in grouped:
                continue
            grouped[series]['patches'].append({
                'patch': patch.get('patch'), 'date': patch.get('date') or '',
                'url': patch.get('url'), 'md5': patch.get('md5') or '',
                'size': patch.get('size') or 0,
                'minimal': patch.get('minimal'),
                'lts': bool(patch.get('lts')),
            })
        out = []
        for series, item in grouped.items():
            item['patches'].sort(key=lambda p: core.ver_tuple(p['patch']), reverse=True)
            item['installed'] = [v for v in core.installed_versions()
                                 if core.series_of(v) == series]
            out.append(item)
        out.sort(key=lambda x: core.ver_tuple(x['series']), reverse=True)
        tarball = (series_meta.get('tarball') or {})
        return self._ok({'series': out, 'fetched_at': data.get('fetched_at') or 0,
                         'cached': cached, 'source': data.get('source') or '',
                         'tarball': {'url_template': tarball.get('url_template'),
                                     'file_template': tarball.get('file_template'),
                                     'glibc': tarball.get('glibc'),
                                     'md5_url_template': tarball.get('md5_url_template'),
                                     'signature_url_template': tarball.get('signature_url_template'),
                                     'gpg_key_url': tarball.get('gpg_key_url'),
                                     'verify': tarball.get('verify')}})

    def releases_refresh(self, args=None):
        bad = self._require_admin()
        if bad:
            return bad
        jobs = core.list_jobs()
        for item in jobs:
            if item.get('kind') == 'releases' and item.get('status') == 'running':
                st = item.get('state') or {}
                if core.pid_alive(int(st.get('pid') or 0), st.get('pid_start') or 0):
                    return self._ok({'job_id': item['job_id'], 'reused': True}, '已有刷新任务在运行')
        try:
            job_id = core.new_job('releases', '刷新 MySQL 版本列表', {},
                                  scope={'ver': ''}, script='sm_releases.py')
        except Exception as e:
            return self._err('启动刷新失败：%s' % e)
        return self._ok({'job_id': job_id, 'reused': False}, '已开始刷新，完成后自动生效')

    def install_methods(self, args=None):
        return self._ok({'methods': [
            {'id': 'binary', 'title': '官方二进制安装', 'desc': '下载 MySQL 官方通用 tarball，校验官方 MD5 与 GPG 签名后解包初始化；最快、最稳，推荐。',
             'download': '80MB~1.1GB', 'time_hint': '2~6 分钟（含下载）', 'offline_ok': True,
             'requires': ['glibc >= 2.17（8.0）/ 2.28（8.4+）', 'libaio', 'libnuma']},
            {'id': 'source', 'title': '源码构建', 'desc': '用 cmake 从 MySQL 官方源码编译，可裁剪组件；耗时长，适合需要定制编译参数或系统 glibc 不满足的原因。',
             'download': '源码包 + 编译', 'time_hint': '20~60 分钟（视 CPU）', 'offline_ok': False,
             'requires': ['cmake >= 3.16', 'gcc/g++', 'Boost（8.0 需下载）', 'OpenSSL 3 开发包']},
        ]})

    # ---------------------------------------------------------------- 依赖预检
    def _installed_packages(self, family):
        names = set()
        if family == 'apt':
            code, out, _ = core.run_cmd(['dpkg-query', '-W', '-f=${Package}\n'], timeout=12)
            if code == 0:
                names = {n.strip().split(':')[0] for n in out.splitlines() if n.strip()}
        else:
            code, out, _ = core.run_cmd(['rpm', '-qa', '--qf', '%{NAME}\n'], timeout=15)
            if code == 0:
                names = {n.strip() for n in out.splitlines() if n.strip()}
        return names

    def _check_pkg(self, spec, installed):
        '''包名支持 a|b 备选与 #cmd（以命令存在判定）。'''
        spec = (spec or '').strip()
        if not spec:
            return {'pkg': spec, 'state': 'ok'}
        if spec.startswith('#'):
            cmd = spec[1:]
            return {'pkg': spec, 'state': 'ok' if core._has(cmd) else 'missing',
                    'cmd': cmd}
        for cand in spec.split('|'):
            if cand in installed:
                return {'pkg': cand, 'state': 'ok'}
        return {'pkg': spec, 'state': 'missing'}

    def _deps_matrix(self, series):
        data = core.load_data('build_deps.json', {}) or {}
        fam = core.distro().get('family') or 'apt'
        src = (data.get('source') or {}).get(fam) or {}
        bin_ = (data.get('binary') or {}).get(fam) or {}
        return data, fam, src, bin_

    def deps_probe(self, args):
        series = str(self._arg(args, 'series', '8.4') or '8.4')
        family = core.distro().get('family') or ''
        if not family:
            return self._err('无法识别发行版（仅支持 apt / dnf / yum）')
        data, fam, src, bin_ = self._deps_matrix(self._arg(args, 'series', '8.4'))
        installed = self._installed_packages(fam)
        mode = str(self._arg(args, 'mode', 'source') or 'source')
        packs = (src.get('packages') or []) if mode == 'source' else (bin_.get('packages') or [])
        required = [self._check_pkg(p, installed) for p in packs]
        missing = [r['pkg'] for r in required if r['state'] != 'ok']
        cmd = {'apt': 'apt-get install -y', 'dnf': 'dnf install -y', 'yum': 'yum install -y'}.get(fam, '')
        plan = []
        if missing and cmd:
            plan.append({'cmd': '%s %s' % (cmd, ' '.join(missing)),
                         'packages': missing, 'note': '缺失包一键安装命令'})
        toolchain = {'cmake': '', 'gcc': '', 'g++': ''}
        for key, exe in (('cmake', 'cmake'), ('gcc', 'gcc'), ('g++', 'g++')):
            code, out, _ = core.run_cmd([exe, '--version'] if exe != 'g++' else [exe, '--version'], timeout=5)
            first = (out or '').splitlines()[0] if (out or '').strip() else ''
            toolchain[key] = first
        return self._ok({'platform': dict(core.distro(), family=fam),
                         'mode': mode,
                         'required': required, 'missing': missing, 'plan': plan,
                         'toolchain': toolchain,
                         'boost': (data.get('boost') or {}).get(series, ''),
                         'source_libs': data.get('source_libs') or {},
                         'cmd_hint': cmd})

    # ---------------------------------------------------------------- 安装预检
    def _pick_patch(self, args):
        series = str(self._arg(args, 'series', '') or '').strip()
        patch = str(self._arg(args, 'patch', '') or '').strip()
        if patch and not core.PATCH_RE.match(patch):
            return '', '', '补丁版本不合法'
        if not patch and series:
            for item in (core.load_data('release_series.json', {}) or {}).get('items', []):
                if item.get('series') == series:
                    patch = item.get('latest_binary') or item.get('latest') or ''
        if not patch:
            return '', '', '需要 series 或 patch 参数'
        series = series or core.series_of(patch)
        if core.series_of(patch) != series:
            return '', '', '补丁版本 %s 不属于版本线 %s' % (patch, series)
        return series, patch, ''

    def _patch_entry(self, series, patch):
        data, _ = self._releases_source()
        for item in data.get('patches') or []:
            if item.get('patch') == patch:
                return item
        return {}

    def _tarball_url(self, series, patch, kind='full'):
        meta = core.load_data('release_series.json', {}) or {}
        tb = meta.get('tarball') or {}
        entry = self._patch_entry(series, patch)
        if kind == 'minimal' and entry.get('minimal'):
            return entry['minimal'].get('url') or ''
        if entry.get('url'):
            return entry['url']
        glibc = (tb.get('glibc') or {}).get(series) or '2.28'
        suffix = (tb.get('suffix') or {}).get('minimal' if kind == 'minimal' else 'full', '')
        name = (tb.get('file_template') or 'mysql-{patch}-linux-glibc{glibc}-x86_64{suffix}.tar.xz') \
            .replace('{patch}', patch).replace('{glibc}', glibc).replace('{suffix}', suffix)
        return ((tb.get('url_template') or 'https://cdn.mysql.com/archives/mysql-{series}/{file}')
                .replace('{series}', series).replace('{file}', name))

    def install_check(self, args):
        series, patch, err = self._pick_patch(args)
        if err:
            return self._err(err)
        method = str(self._arg(args, 'method', 'binary') or 'binary').strip()
        if method not in ('binary', 'source'):
            return self._err('安装方式不支持')
        blockers, warnings = [], []
        resume = self._flag(args, 'resume', False)
        basedir = os.path.join(core.MYSQL_ROOT, patch)
        datadir = os.path.join(core.DATADIR_ROOT, patch)
        if os.path.isdir(basedir):
            if resume:
                warnings.append('断点重试：复用已解包的 %s，跳过下载与解压' % basedir)
            else:
                blockers.append('版本目录已存在：%s（如需重装请先卸载该版本，或加 resume=1 断点重试）' % basedir)
        reg = self._reg()
        exist_rec = (reg.get('versions') or {}).get(patch) or {}
        if exist_rec and not resume:
            blockers.append('该版本已在注册表中登记')
        host = core.host_info()
        entry = self._patch_entry(series, patch)
        need = 0
        if method == 'binary':
            size = int(entry.get('size') or 0)
            if not size:
                warnings.append('版本 %s 没有内置下载记录，将按命名规则拼装官方地址，下载时以官方 MD5 为准' % patch)
            need = int(size * 2.2) if size else (3 << 30)
        else:
            need = 12 << 30
        if host['disk_free'] < need:
            blockers.append('磁盘空间不足：需要约 %.1f GB，剩余 %.1f GB' % (need / 1073741824.0, host['disk_free'] / 1073741824.0))
        if host['mem_total'] and host['mem_total'] < (1 << 30):
            warnings.append('内存小于 1GB，MySQL 8.x 可能无法稳定运行')
        port = self._int(args, 'port', 0, 0, 65535) or core.free_port()
        if not port:
            blockers.append('没有可用端口（3306-3400 已占满）')
        elif core.port_listening(port):
            blockers.append('端口 %d 已被占用' % port)
        glibc_ok, glibc_ver = self._check_glibc(series)
        if method == 'binary' and not glibc_ok:
            blockers.append('系统 glibc %s 低于该版本要求（8.0 需 2.17，8.4+ 需 2.28），请改用源码构建' % glibc_ver)
        deps_ok = True
        if method == 'source':
            probe = self.deps_probe({'series': series, 'mode': 'source'})
            if probe.get('status'):
                missing = probe['data'].get('missing') or []
                if missing:
                    deps_ok = False
                    warnings.append('缺少 %d 个构建依赖，安装时会自动尝试补全（失败则中止）' % len(missing))
        else:
            probe = self.deps_probe({'series': series, 'mode': 'binary'})
            if probe.get('status'):
                missing = probe['data'].get('missing') or []
                if missing:
                    warnings.append('缺少运行时依赖：%s（安装时会自动补全）' % ' '.join(missing[:6]))
        if core.distro().get('family') == 'apt' and not self._lib_present('libaio.so.1') \
                and self._lib_present('libaio.so.1t64'):
            warnings.append('Debian 13 只提供 libaio.so.1t64，安装器会自动补 libaio.so.1 兼容软链')
        if not core.systemd_available():
            warnings.append('系统未使用 systemd，将以 mysqld --daemonize 方式守护进程')
        if not core.db_available():
            warnings.append('后端缺少 pymysql，管理功能不可用（需在面板 pyenv 下运行）')
        return self._ok({'ok': not blockers, 'blockers': blockers, 'warnings': warnings,
                         'series': series, 'patch': patch, 'method': method,
                         'plan': {'port': port, 'datadir': datadir, 'basedir': basedir,
                                  'socket': os.path.join(core.RUN_ROOT, patch, 'mysql.sock'),
                                  'memory': {'total': host.get('mem_total') or 0,
                                             'available': host.get('mem') or 0},
                                  'disk_free': host['disk_free'],
                                  'need_bytes': need, 'deps_ok': deps_ok,
                                  'url': self._tarball_url(series, patch) if method == 'binary' else '',
                                  'download_size': int(entry.get('size') or 0) if method == 'binary' else 0,
                                  'md5': entry.get('md5') or ''},
                         'glibc': glibc_ver})

    @staticmethod
    def _lib_present(name):
        for folder in ('/lib/x86_64-linux-gnu', '/usr/lib/x86_64-linux-gnu', '/lib64', '/usr/lib64'):
            if os.path.isfile(os.path.join(folder, name)):
                return True
        return False

    def _check_glibc(self, series):
        try:
            import ctypes
            libc = ctypes.CDLL('libc.so.6')
            libc.gnu_get_libc_version.restype = ctypes.c_char_p
            ver = (libc.gnu_get_libc_version() or b'').decode()
        except Exception:
            ver = ''
        need = '2.17' if series == '8.0' else '2.28'
        try:
            ok = core.ver_tuple(ver) >= core.ver_tuple(need)
        except Exception:
            ok = False
        return ok, ver

    def _gen_password(self, length=20):
        alphabet = string.ascii_letters + string.digits + '!#%_-+=?'
        return ''.join(secrets.choice(alphabet) for _ in range(length))

    # ---------------------------------------------------------------- 安装执行
    def install_start(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        check = self.install_check(args)
        if not check.get('status'):
            return check
        plan = check['data']
        if plan['blockers']:
            return self._err('；'.join(plan['blockers']))
        series, patch = plan['series'], plan['patch']
        method = plan['method']
        port = plan['plan']['port']
        basedir = plan['plan']['basedir']
        datadir = plan['plan']['datadir']
        rundir = os.path.join(core.RUN_ROOT, patch)
        password = str(self._arg(args, 'root_password', '') or '') or self._gen_password(20)
        root_user = 'root'
        rec = {
            'v': patch, 'series': series, 'basedir': basedir, 'datadir': datadir,
            'rundir': rundir,
            'socket': os.path.join(rundir, 'mysql.sock'),
            'pid_file': os.path.join(rundir, 'mysql.pid'),
            'cnf': os.path.join(rundir, 'my.cnf'),
            'unit': 'sql-manager-mysql-%s' % patch.replace('.', '_'),
            'port': port, 'root_user': root_user, 'root_password': password,
            'origin': 'installing', 'method': method, 'installed_at': int(time.time()),
        }
        try:
            os.makedirs(rundir, exist_ok=True)
            os.chmod(rundir, 0o750)
        except OSError:
            pass

        def _reserve(r):
            r.setdefault('versions', {})[patch] = rec
            r.setdefault('ports', {})[str(port)] = patch
            return True
        core.update_registry(_reserve)
        payload = {
            'ver': patch, 'series': series, 'method': method, 'port': port,
            'basedir': basedir, 'datadir': datadir, 'url': plan['plan'].get('url') or '',
            'md5': plan['plan'].get('md5') or '', 'root_password': password,
            'root_user': root_user, 'socket': rec['socket'], 'pid_file': rec['pid_file'],
            'cnf': rec['cnf'], 'unit': rec['unit'],
            'archive': str(self._arg(args, 'archive', '') or ''),
            'cmake_extra': str(self._arg(args, 'cmake_extra', '') or ''),
            'opt_profile': str(self._arg(args, 'opt_profile', 'general-8g') or 'general-8g'),
        }
        script = 'sm_install.py' if method == 'binary' else 'sm_build.py'
        title = ('安装 MySQL %s（官方二进制）' if method == 'binary' else '构建 MySQL %s（源码）') % patch
        try:
            job_id = core.new_job('install' if method == 'binary' else 'build', title,
                                  payload, scope={'ver': patch}, script=script)
        except Exception as e:
            def _rollback(r):
                (r.get('versions') or {}).pop(patch, None)
                (r.get('ports') or {}).pop(str(port), None)
            core.update_registry(_rollback)
            return self._err('启动安装任务失败：%s' % e)
        core.audit('install_start', {'ver': patch, 'method': method, 'port': port,
                                     'job_id': job_id})
        return self._ok({'job_id': job_id, 'ver': patch, 'port': port,
                         'root_password': password}, '安装已开始')

    def build_start(self, args):
        args2 = dict(args or {})
        args2['method'] = 'source'
        return self.install_start(args2)

    # ---------------------------------------------------------------- 卸载
    def uninstall_check(self, args):
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        rec = self._rec(ver)
        state = core.service_state(rec)
        blockers, warnings = [], []
        if state['running']:
            blockers.append('服务正在运行，请先停止后再卸载')
        back = self._backup_files(ver) if hasattr(self, '_backup_files') else []
        if back:
            warnings.append('该版本有 %d 个备份文件（%s），卸载不会删除它们' % (
                len(back), core.BACKUP_DIR))
        artifacts = []
        for label, path in (('basedir', rec.get('basedir')), ('datadir', rec.get('datadir')),
                            ('rundir', rec.get('rundir'))):
            if path and os.path.exists(path):
                artifacts.append({'label': label, 'path': path,
                                  'size': core.dir_size(path, 60000)})
        unit = core.unit_path(rec)
        if os.path.isfile(unit):
            artifacts.append({'label': 'unit', 'path': unit, 'size': os.path.getsize(unit)})
        total = sum(a['size'] for a in artifacts)
        return self._ok({'ok': not blockers, 'blockers': blockers, 'warnings': warnings,
                         'artifacts': artifacts, 'total_size': total,
                         'protect': [{'name': '备份目录', 'size': core.dir_size(core.BACKUP_DIR, 20000)},
                                     {'name': '配置快照', 'size': core.dir_size(core.SNAP_DIR, 20000)}]})

    def uninstall_version(self, args):
        bad = self._require_admin()
        if bad:
            return bad
        ver, bad = self._need_ver(args)
        if bad:
            return bad
        if not self._flag(args, 'confirm', False):
            return self._err('危险操作：需要 confirm=1 确认卸载 %s' % ver)
        rec = self._rec(ver)
        state = core.service_state(rec)
        drop_data = self._flag(args, 'drop_data', True)
        if state['running']:
            if not self._flag(args, 'force', False):
                return self._err('服务正在运行，请先停止或加 force=1')
            core.service_stop(rec)
            time.sleep(1)
        removed, kept, errors = [], [], []
        unit = core.unit_path(rec)
        if os.path.isfile(unit):
            core.run_cmd(['systemctl', 'disable', '--now', '%s.service' % rec.get('unit')], timeout=60)
            try:
                os.remove(unit)
                removed.append(unit)
            except OSError as e:
                errors.append(str(e))
            core.run_cmd(['systemctl', 'daemon-reload'], timeout=20)
        targets = [rec.get('basedir'), rec.get('rundir')]
        if drop_data:
            targets.append(rec.get('datadir'))
        else:
            kept.append(rec.get('datadir') or '')
        for path in targets:
            if not path or not os.path.exists(path):
                continue
            if not str(path).startswith((core.MYSQL_ROOT, core.RUN_DIR)):
                errors.append('拒绝删除越界路径：%s' % path)
                continue
            if shutil.rmtree(path, ignore_errors=True) or not os.path.exists(path):
                removed.append(path)
            else:
                errors.append('删除失败：%s' % path)

        def _drop(r):
            (r.get('versions') or {}).pop(ver, None)
            (r.get('ports') or {}).pop(str(rec.get('port') or ''), None)
            if r.get('default') == ver:
                r['default'] = ''
            return True
        core.update_registry(_drop)
        core.audit('uninstall_version', {'ver': ver, 'drop_data': drop_data,
                                         'removed': removed})
        msg = '已卸载 %s' % ver + ('，数据目录已删除' if drop_data else '，数据目录已保留')
        if errors:
            msg += '；有 %d 项未清理' % len(errors)
        return self._ok({'removed': removed, 'kept': kept, 'errors': errors}, msg)