# -*- coding: utf-8 -*-
"""单实例安装、版本列表、依赖预检、面板集成自检与卸载。

v1.1.0 起本插件只管理**一个** MySQL 实例，并接管面板标准路径：
  basedir /www/server/mysql、datadir /www/server/data、socket /tmp/mysql.sock、
  port 3306、配置 /etc/my.cnf、服务脚本 /etc/init.d/mysqld、标记 /www/server/mysql/version.pl。
"""

import os
import re
import json
import time
import shutil
import secrets
import string

import sm_core as core

DEFAULT_SERIES = '8.4'
DEFAULT_PATCH = '8.4.13'
# 允许安装的版本线：以 data/release_series.json 里存在的版本线为准（含 26.x 创新版）。
# 单实例约束由 install_check 的「已存在实例」blocker 保证，而不是靠锁死版本。
FALLBACK_SERIES = ('8.0', '8.4', '9.7', '26.10')


class InstMixin(object):

    # ---------------------------------------------------------------- 状态
    def versions(self, args=None):
        rows = [self._version_row(rec) for rec in self._all_versions()]
        reg = self._reg()
        instance = rows[0] if rows else None
        return self._ok({'versions': rows, 'count': len(rows), 'instance': instance,
                         'single_instance': True,
                         'panel': core.panel_recognized(),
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
        bundled = self._releases_db() or {}
        cache = core.read_json(os.path.join(core.DB_DIR, 'releases_cache.json'), None)
        if not (isinstance(cache, dict) and cache.get('patches')):
            return bundled, False
        merged = {p.get('patch'): p for p in (bundled.get('patches') or []) if p.get('patch')}
        for patch in cache.get('patches') or []:
            key = patch.get('patch')
            if not key:
                continue
            item = dict(merged.get(key) or {})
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
            series = item['series']
            grouped[series] = {
                'series': series, 'title': item.get('title'),
                'kind': item.get('kind'), 'lts': bool(item.get('lts')),
                'release_date': item.get('release_date'), 'eol': item.get('eol'),
                'support_end': item.get('support_end'), 'latest': item.get('latest'),
                'latest_binary': item.get('latest_binary'),
                'policy': item.get('policy'), 'recommended': bool(item.get('recommended')),
                'is_eol': item.get('policy') == 'eol',
                'installable': series in self.allowed_series(),
                'note': item.get('note'), 'patches': [],
            }
        for patch in data.get('patches') or []:
            series = patch.get('series') or core.series_of(patch.get('patch'))
            if series not in grouped:
                continue
            grouped[series]['patches'].append({
                'patch': patch.get('patch'), 'date': patch.get('date') or '',
                'url': patch.get('url'), 'md5': patch.get('md5') or '',
                'size': patch.get('size') or 0, 'minimal': patch.get('minimal'),
                'lts': bool(patch.get('lts')),
                'recommended': patch.get('patch') == DEFAULT_PATCH,
            })
        probed = core.read_json(os.path.join(core.DB_DIR, 'releases_latest.json'), {}) or {}
        probed_latest = {k: (v or {}).get('patch') for k, v in (probed.get('latest') or {}).items()}
        out = []
        for series, item in grouped.items():
            item['patches'].sort(key=lambda x: core.ver_tuple(x['patch']), reverse=True)
            item['installed'] = core.installed_version()
            # 以「已探测到的最大补丁」为准修正最新版本（缓存/内置数据可能落后于官方）
            if item['patches']:
                best = item['patches'][0]['patch']
                if core.ver_tuple(best) > core.ver_tuple(item.get('latest') or ''):
                    item['latest'] = best
                    item['latest_binary'] = best
                    item['latest_source'] = 'official-probe'
            if probed_latest.get(series):
                item['latest_source'] = 'official-probe'
            item['latest_checked_at'] = probed.get('checked_at') or 0
            out.append(item)
        out.sort(key=lambda x: (not x['recommended'], core.ver_tuple(x['series'])), reverse=False)
        tarball = (series_meta.get('tarball') or {})
        return self._ok({'series': out, 'fetched_at': data.get('fetched_at') or 0,
                         'cached': cached, 'source': data.get('source') or '',
                         'default_series': DEFAULT_SERIES, 'default_patch': DEFAULT_PATCH,
                         'single_instance': True, 'installed': core.installed_version(),
                         'tarball': {'url_template': tarball.get('url_template'),
                                     'file_template': tarball.get('file_template'),
                                     'glibc': tarball.get('glibc'),
                                     'md5_url_template': tarball.get('md5_url_template'),
                                     'signature_url_template': tarball.get('signature_url_template'),
                                     'gpg_key_url': tarball.get('gpg_key_url'),
                                     'verify': tarball.get('verify')}})

    def releases_latest(self, args=None):
        """安装页打开时调用：返回官方最新版本（带 6 小时 TTL）。

        缓存新鲜则直接返回；过期则启动后台刷新任务（不阻塞请求），
        前端收到 refreshing=true 后可轮询 job 或稍后重新拉 releases()。
        """
        ttl = int(self._arg(args, 'ttl', '') or 6 * 3600)
        path = os.path.join(core.DB_DIR, 'releases_latest.json')
        data = core.read_json(path, None)
        now = int(time.time())
        checked = int((data or {}).get('checked_at') or 0)
        fresh = bool(data) and (now - checked) < ttl
        refreshing = False
        job_id = ''
        if not fresh:
            for item in core.list_jobs():
                if item.get('kind') == 'releases' and item.get('status') == 'running':
                    st = item.get('state') or {}
                    if core.pid_alive(int(st.get('pid') or 0), st.get('pid_start') or 0):
                        refreshing = True
                        job_id = item['job_id']
                        break
            if not refreshing:
                try:
                    job_id = core.new_job('releases', '获取官方最新版本', {},
                                          scope={'ver': ''}, script='sm_releases.py')
                    refreshing = True
                except Exception:
                    refreshing = False
        return self._ok({'latest': (data or {}).get('latest') or {},
                         'checked_at': checked, 'fresh': fresh,
                         'refreshing': refreshing, 'job_id': job_id,
                         'ttl': ttl,
                         'source': (data or {}).get('source') or ''})

    def releases_refresh(self, args=None):
        bad = self._require_admin()
        if bad:
            return bad
        for item in core.list_jobs():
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
        return self._ok({'single_instance': True,
                         'target': {'basedir': core.MYSQL_ROOT, 'datadir': core.DATADIR_ROOT,
                                    'socket': core.MYSQL_SOCKET, 'port': core.MYSQL_PORT,
                                    'cnf': core.MYSQL_CNF,
                                    'initd': core.INITD_MYSQLD},
                         'methods': [
            {'id': 'binary', 'title': '官方二进制安装', 'desc': '下载 MySQL 官方通用 tarball，校验官方 MD5 与 GPG 签名后解包初始化；最快、最稳，推荐。',
             'download': '80MB~1.1GB', 'time_hint': '2~6 分钟（含下载）', 'offline_ok': True,
             'requires': ['glibc >= 2.17（8.0）/ 2.28（8.4+）', 'libaio', 'libnuma']},
            {'id': 'source', 'title': '源码构建', 'desc': '用 cmake 从 MySQL 官方源码编译，可裁剪组件；耗时长，适合需要定制编译参数或系统 glibc 不满足的机器。',
             'download': '源码包 + 编译', 'time_hint': '20~60 分钟（视 CPU）', 'offline_ok': False,
             'requires': ['cmake >= 3.16', 'gcc/g++', 'Boost（8.0 需下载）', 'OpenSSL 3 开发包']},
        ]})

    # ---------------------------------------------------------------- 依赖预检
    def _installed_packages(self, family):
        names = set()
        if family == 'apt':
            code, out, _ = core.run_cmd(['dpkg-query', '-W', '-f=${Package}\n'], timeout=12)
        else:
            code, out, _ = core.run_cmd(['rpm', '-qa', '--qf', '%{NAME}\n'], timeout=15)
        if code == 0:
            names = {n.strip().split(':')[0] for n in out.splitlines() if n.strip()}
        return names

    def _check_pkg(self, spec, installed):
        spec = (spec or '').strip()
        if not spec:
            return {'pkg': spec, 'state': 'ok'}
        if spec.startswith('#'):
            cmd = spec[1:]
            return {'pkg': spec, 'state': 'ok' if core._has(cmd) else 'missing', 'cmd': cmd}
        for cand in spec.split('|'):
            if cand in installed:
                return {'pkg': cand, 'state': 'ok'}
        return {'pkg': spec, 'state': 'missing'}

    def deps_probe(self, args):
        series = str(self._arg(args, 'series', DEFAULT_SERIES) or DEFAULT_SERIES)
        family = core.distro().get('family') or ''
        if not family:
            return self._err('无法识别发行版（仅支持 apt / dnf / yum）')
        data, fam, src, bin_ = self._deps_matrix(series)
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
        toolchain = {}
        for key in ('cmake', 'gcc', 'g++'):
            code, out, _ = core.run_cmd([key, '--version'], timeout=5)
            toolchain[key] = (out or '').splitlines()[0] if (out or '').strip() else ''
        return self._ok({'platform': dict(core.distro(), family=fam), 'mode': mode,
                         'required': required, 'missing': missing, 'plan': plan,
                         'toolchain': toolchain,
                         'boost': (data.get('boost') or {}).get(series, ''),
                         'source_libs': data.get('source_libs') or {}, 'cmd_hint': cmd})

    def _deps_matrix(self, series):
        data = core.load_data('build_deps.json', {}) or {}
        fam = core.distro().get('family') or 'apt'
        src = (data.get('source') or {}).get(fam) or {}
        bin_ = (data.get('binary') or {}).get(fam) or {}
        return data, fam, src, bin_

    # ---------------------------------------------------------------- 安装预检
    def allowed_series(self):
        '''允许安装的版本线（来自 release_series 数据，按版本号排序）。'''
        meta = core.load_data('release_series.json', {}) or {}
        series = [str(item.get('series') or '').strip()
                  for item in (meta.get('items') or []) if item.get('series')]
        series = [x for x in series if x]
        if not series:
            return list(FALLBACK_SERIES)
        try:
            series.sort(key=core.ver_tuple)
        except Exception:
            series.sort()
        return series

    def _pick_patch(self, args):
        series = str(self._arg(args, 'series', '') or '').strip() or DEFAULT_SERIES
        patch = str(self._arg(args, 'patch', '') or '').strip() or DEFAULT_PATCH
        if not core.PATCH_RE.match(patch):
            return '', '', '补丁版本不合法'
        allowed = self.allowed_series()
        if series not in allowed:
            return '', '', '不支持的版本线：%s（可选 %s）' % (series, ' / '.join(allowed))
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
        cur = core.installed_version()
        resume = self._flag(args, 'resume', False)
        if cur and not resume:
            blockers.append('已存在 MySQL 实例 %s（本插件只管理一个实例，请先在实例页卸载）' % cur)
        if cur and cur != patch and not resume:
            blockers.append('已安装 %s，与目标 %s 不同；换版本需先卸载' % (cur, patch))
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
        if cur and resume:
            warnings.append('断点重试：复用已解包的 %s，跳过下载与解压' % core.MYSQL_ROOT)
        if core.port_listening(core.MYSQL_PORT) and not cur:
            blockers.append('端口 %d 已被其它进程占用' % core.MYSQL_PORT)
        glibc_ok, glibc_ver = self._check_glibc(series)
        if method == 'binary' and not glibc_ok:
            blockers.append('系统 glibc %s 低于该版本要求（8.0 需 2.17，8.4+ 需 2.28），请改用源码构建' % glibc_ver)
        if method == 'source':
            probe = self.deps_probe({'series': series, 'mode': 'source'})
            if probe.get('status') and probe['data'].get('missing'):
                warnings.append('缺少 %d 个构建依赖，安装时会自动尝试补全（失败则中止）' % len(probe['data']['missing']))
        else:
            probe = self.deps_probe({'series': series, 'mode': 'binary'})
            if probe.get('status') and probe['data'].get('missing'):
                warnings.append('缺少运行时依赖：%s（安装时会自动补全）' % ' '.join(probe['data']['missing'][:6]))
        if core.distro().get('family') == 'apt' and not self._lib_present('libaio.so.1') \
                and self._lib_present('libaio.so.1t64'):
            warnings.append('Debian 13 只提供 libaio.so.1t64，安装器会自动补 libaio.so.1 兼容软链')
        if not core.systemd_available():
            warnings.append('系统未使用 systemd，将用 mysqld --daemonize 方式守护')
        if not core.db_available():
            warnings.append('后端缺少 pymysql，管理功能不可用（需在面板 pyenv 下运行）')
        warnings.append('安装会接管面板标准路径 /www/server/mysql 与 /etc/my.cnf，面板原生「数据库」功能将直接可用')
        return self._ok({'ok': not blockers, 'blockers': blockers, 'warnings': warnings,
                         'series': series, 'patch': patch, 'method': method,
                         'single_instance': True,
                         'plan': {'port': core.MYSQL_PORT,
                                  'datadir': core.DATADIR_ROOT,
                                  'basedir': core.MYSQL_ROOT,
                                  'socket': core.MYSQL_SOCKET,
                                  'cnf': core.MYSQL_CNF,
                                  'memory': {'total': host.get('mem_total') or 0,
                                             'available': host.get('mem') or 0},
                                  'disk_free': host['disk_free'], 'need_bytes': need,
                                  'deps_ok': True,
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
        series, patch, method = plan['series'], plan['patch'], plan['method']
        password = str(self._arg(args, 'root_password', '') or '') or self._gen_password(20)
        rec = {
            'v': patch, 'series': series,
            'basedir': core.MYSQL_ROOT, 'datadir': core.DATADIR_ROOT,
            'socket': core.MYSQL_SOCKET, 'pid_file': core.MYSQL_PID,
            'cnf': core.MYSQL_CNF, 'unit': core.UNIT_NAME,
            'port': core.MYSQL_PORT, 'root_user': 'root', 'root_password': password,
            'origin': 'installing', 'method': method, 'installed_at': int(time.time()),
        }

        def _reserve(r):
            r['versions'] = {patch: rec}
            r['ports'] = {str(core.MYSQL_PORT): patch}
            r['default'] = patch
            r['schema'] = 2
            return True
        core.update_registry(_reserve)
        payload = {
            'ver': patch, 'series': series, 'method': method, 'port': core.MYSQL_PORT,
            'basedir': core.MYSQL_ROOT, 'datadir': core.DATADIR_ROOT,
            'url': plan['plan'].get('url') or '', 'md5': plan['plan'].get('md5') or '',
            'root_password': password, 'root_user': 'root',
            'socket': core.MYSQL_SOCKET, 'pid_file': core.MYSQL_PID,
            'cnf': core.MYSQL_CNF, 'unit': core.UNIT_NAME,
            'archive': str(self._arg(args, 'archive', '') or ''),
            'cmake_extra': str(self._arg(args, 'cmake_extra', '') or ''),
            'opt_profile': str(self._arg(args, 'opt_profile', 'general-8g') or 'general-8g'),
            'panel_integration': True,
        }
        script = 'sm_install.py' if method == 'binary' else 'sm_build.py'
        title = ('安装 MySQL %s（官方二进制）' if method == 'binary' else '构建 MySQL %s（源码）') % patch
        try:
            job_id = core.new_job('install' if method == 'binary' else 'build', title,
                                  payload, scope={'ver': patch}, script=script)
        except Exception as e:
            def _rollback(r):
                r['versions'] = {}
                r['ports'] = {}
                r['default'] = ''
            core.update_registry(_rollback)
            return self._err('启动安装任务失败：%s' % e)
        core.audit('install_start', {'ver': patch, 'method': method, 'job_id': job_id,
                                     'panel_integration': True})
        return self._ok({'job_id': job_id, 'ver': patch, 'port': core.MYSQL_PORT,
                         'root_password': password, 'single_instance': True}, '安装已开始')

    def build_start(self, args):
        args2 = dict(args or {})
        args2['method'] = 'source'
        return self.install_start(args2)

    # ---------------------------------------------------------------- 面板集成
    def panel_status(self, args=None):
        cur = core.installed_version()
        rec = core.version_record(self._reg(), cur)
        info = core.panel_recognized()
        checks = []
        penalty = 0
        labels = {
            'basedir': ('面板程序目录 /www/server/mysql', '面板硬编码该路径，缺失则面板无法管理 MySQL'),
            'mysqld': ('mysqld 可执行文件', '缺少 /www/server/mysql/bin/mysqld'),
            'version_pl': ('版本标记 version.pl', '面板据此判断已安装版本'),
            'initd': ('服务脚本 /etc/init.d/mysqld', '面板起停 MySQL 调用它'),
            'cnf_socket': ('/etc/my.cnf 的 socket', '面板从 /etc/my.cnf 读取 socket 连接数据库'),
            'cnf_port': ('/etc/my.cnf 的 port=3306', '面板按 3306 连接数据库'),
            'mysql_root': ('面板凭据 config.mysql_root', '面板用该密码连 MySQL，必须与实例 root 密码一致'),
        }
        for key, ok in (info.get('checks') or {}).items():
            title, detail = labels.get(key, (key, ''))
            checks.append({'id': key, 'title': title, 'level': 'ok' if ok else 'risk',
                           'detail': detail if not ok else '正常',
                           'fix': '' if ok else 'panel_repair'})
            if not ok:
                penalty += 16
        score = max(0, 100 - penalty)
        return self._ok({'recognized': info.get('recognized'), 'checks': checks,
                         'score': score, 'instance': cur,
                         'paths': {'basedir': core.MYSQL_ROOT, 'datadir': core.DATADIR_ROOT,
                                   'socket': core.MYSQL_SOCKET, 'port': core.MYSQL_PORT,
                                   'cnf': core.MYSQL_CNF, 'initd': core.INITD_MYSQLD,
                                   'version_pl': core.MYSQL_VERSION_PL,
                                   'panel_db': core.PANEL_DB},
                         'version_pl': core.read_version_pl(),
                         'panel_mysql_root_set': bool(core.panel_mysql_root()),
                         'evidence': {'version_pl_exists': os.path.isfile(core.MYSQL_VERSION_PL),
                                      'initd_exists': os.path.isfile(core.INITD_MYSQLD),
                                      'cnf_exists': os.path.isfile(core.MYSQL_CNF)}})

    def panel_repair(self, args=None):
        '''把面板集成所需文件/凭据补齐（幂等）。'''
        bad = self._require_admin()
        if bad:
            return bad
        ver = core.installed_version()
        if not ver:
            return self._err('尚未安装 MySQL 实例，无法进行面板集成修复')
        rec = core.version_record(self._reg(), ver)
        fixed = []
        core.write_version_pl(ver)
        fixed.append(core.MYSQL_VERSION_PL)
        core.write_unit(rec)
        fixed.append(core.INITD_MYSQLD)
        pw = rec.get('root_password') or ''
        if pw:
            core.set_panel_mysql_root(pw)
            fixed.append('config.mysql_root')
        info = core.panel_recognized()
        core.audit('panel_repair', {'ver': ver, 'fixed': fixed,
                                    'recognized': info.get('recognized')})
        return self._ok({'fixed': fixed, 'recognized': info.get('recognized'),
                         'checks': info.get('checks')},
                        '面板集成已修复' if info.get('recognized') else '已补齐文件，仍有项未通过（见 checks）')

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
            warnings.append('该实例有 %d 个备份文件（%s），卸载不会删除它们' % (len(back), core.BACKUP_DIR))
        artifacts = []
        for label, path in (('basedir', core.MYSQL_ROOT), ('datadir', core.DATADIR_ROOT)):
            if path and os.path.exists(path):
                artifacts.append({'label': label, 'path': path,
                                  'size': core.dir_size(path, 60000)})
        for path in (core.MYSQL_CNF, core.INITD_MYSQLD, core.MYSQL_VERSION_PL,
                     os.path.join(core.UNIT_DIR, '%s.service' % core.UNIT_NAME)):
            if os.path.isfile(path):
                artifacts.append({'label': 'file', 'path': path,
                                  'size': os.path.getsize(path)})
        total = sum(a['size'] for a in artifacts)
        warnings.append('卸载会同时清理 /www/server/mysql、/www/server/data、/etc/my.cnf、/etc/init.d/mysqld')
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
        confirm = str(self._arg(args, 'confirm', '') or '').strip()
        if confirm not in ('1', 'true', 'yes', ver):
            return self._err('危险操作：需要 confirm=1 或 confirm=%s 确认卸载' % ver)
        rec = self._rec(ver)
        drop_data = self._flag(args, 'drop_data', True)
        if core.service_state(rec)['running']:
            if not self._flag(args, 'force', False):
                return self._err('服务正在运行，请先停止或加 force=1')
            core.service_stop(rec)
            time.sleep(1)
        removed, kept, errors = [], [], []
        if os.path.isfile(os.path.join(core.UNIT_DIR, '%s.service' % core.UNIT_NAME)):
            core.run_cmd(['systemctl', 'disable', '--now', '%s.service' % core.UNIT_NAME], timeout=60)
            try:
                os.remove(os.path.join(core.UNIT_DIR, '%s.service' % core.UNIT_NAME))
                removed.append(os.path.join(core.UNIT_DIR, '%s.service' % core.UNIT_NAME))
            except OSError as e:
                errors.append(str(e))
            core.run_cmd(['systemctl', 'daemon-reload'], timeout=20)
        for path in (core.MYSQL_CNF, core.INITD_MYSQLD):
            try:
                if os.path.isfile(path):
                    os.remove(path)
                    removed.append(path)
            except OSError as e:
                errors.append(str(e))
        targets = [core.MYSQL_ROOT]
        if drop_data:
            targets.append(core.DATADIR_ROOT)
        else:
            kept.append(core.DATADIR_ROOT)
        for path in targets:
            if not path or not os.path.exists(path):
                continue
            if not str(path).startswith(('/www/server/mysql', '/www/server/data')):
                errors.append('拒绝删除越界路径：%s' % path)
                continue
            if shutil.rmtree(path, ignore_errors=True) or not os.path.exists(path):
                removed.append(path)
            else:
                errors.append('删除失败：%s' % path)

        def _drop(r):
            r['versions'] = {}
            r['ports'] = {}
            r['default'] = ''
            return True
        core.update_registry(_drop)
        core.audit('uninstall_version', {'ver': ver, 'drop_data': drop_data,
                                         'removed': removed})
        msg = '已卸载 MySQL %s' % ver + ('，数据目录已删除' if drop_data else '，数据目录已保留')
        if errors:
            msg += '；有 %d 项未清理' % len(errors)
        return self._ok({'removed': removed, 'kept': kept, 'errors': errors}, msg)