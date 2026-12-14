/*!
 * sql_manager 前端主逻辑
 * - 所有数据来自 /plugin?action=a&name=sql_manager&s=<method>
 * - ?mock=1 时使用内置演示数据，可完全离线渲染 9 个页签
 * - 根节点固定为 #sm-root；脚本不向 body 另建根节点
 */
(function () {
  'use strict';

  var PLUGIN = 'sql_manager';
  var MOCK = /[?&]mock=1/.test(location.search);
  // ?mock=1&fresh=1：演示「尚未安装」的单实例向导（装完自动切换为实例管理页）
  var FRESH = MOCK && /[?&]fresh=1/.test(location.search);
  var AUTH_ERROR = /认证失败|CSRF|csrf|登录.{0,6}过期|请重新登录/;

  var TABS = [
    { id: 'overview', label: '概览' },
    { id: 'install', label: '安装' },
    { id: 'service', label: '服务' },
    { id: 'database', label: '数据库' },
    { id: 'user', label: '用户' },
    { id: 'backup', label: '备份' },
    { id: 'config', label: '配置' },
    { id: 'monitor', label: '监控' },
    { id: 'log', label: '日志' }
  ];

  // 全局状态：视图数据按页签缓存，切版本时统一失效
  var state = {
    tab: 'overview',
    current: null,
    versions: [],
    seq: 0,
    loading: 0,
    data: {},
    dataVer: {},
    tabError: {},
    install: {
      series: '8.4', patch: '8.4.13', method: 'binary',
      check: null, checkError: null, checking: false, checkSeq: 0,
      jobId: '', job: null, jobTail: [], jobTimer: 0,
      form: { root_password: '' }
    },
    db: {
      sub: 'list', search: '', sort: 'size',
      detail: null, detailError: null,
      query: { sql: '', db: '', limit: 200, result: null, error: null, running: false },
      lastOutput: null
    },
    user: { search: '', grants: null, grantsFor: null },
    backup: { filter: 'all', jobId: '', job: null, jobTail: [], jobTimer: 0, schedule: null, scheduleError: null },
    config: {
      pending: {},
      open: {}, kbOpen: {}, expanded: false,
      runtime: null, runtimeQuery: '', runtimeLoading: false,
      saveResult: null
    },
    monitor: { range: '1h', snapshot: null, diagnose: null, slow: null, repl: null },
    log: { kind: 'error', lines: 200, autoScroll: true, query: '', file: '', autoTimer: 0 },
    jobs: [],
    jobWatch: {},
    drawer: null
  };

  var ROOT = null;

  // ---------------------------------------------------------------- 基础工具
  function rootEl() {
    if (ROOT && ROOT.isConnected) return ROOT;
    ROOT = document.getElementById('sm-root');
    return ROOT;
  }
  function $(sel, root) {
    var base = root || rootEl() || document;
    return base.querySelector(sel);
  }
  function $$(sel, root) {
    var base = root || rootEl() || document;
    return Array.prototype.slice.call(base.querySelectorAll(sel));
  }
  function el(tag, attrs, html) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (html != null) node.innerHTML = html;
    return node;
  }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function attr(value) { return esc(value); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtNum(n, digits) {
    if (n == null || n === '' || isNaN(Number(n))) return '--';
    var v = Number(n);
    if (digits != null) return v.toFixed(digits);
    return v.toLocaleString('en-US');
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1099511627776) return (n / 1099511627776).toFixed(2) + ' TB';
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }
  function fmtRate(n) {
    n = Number(n) || 0;
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB/s';
    if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB/s';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB/s';
    return n + ' B/s';
  }
  function fmtPct(v, digits) {
    if (v == null || isNaN(Number(v))) return '--';
    var n = Number(v);
    if (n > 0 && n <= 1) n = n * 100;
    return n.toFixed(digits == null ? 1 : digits) + '%';
  }
  function fmtTs(ts) {
    if (!ts) return '--';
    var d = new Date(Number(ts) * 1000);
    if (isNaN(d.getTime())) return '--';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function fmtTime(ts) {
    if (!ts) return '--';
    var d = new Date(Number(ts) * 1000);
    if (isNaN(d.getTime())) return '--';
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtDuration(seconds) {
    var s = Math.max(0, Math.round(Number(seconds) || 0));
    if (s < 60) return s + ' 秒';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' 分 ' + (s % 60) + ' 秒';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' 小时 ' + (m % 60) + ' 分';
    return Math.floor(h / 24) + ' 天 ' + (h % 24) + ' 小时';
  }
  function fmtAgo(ts) {
    if (!ts) return '--';
    var diff = Math.floor(Date.now() / 1000 - Number(ts));
    if (diff < 5) return '刚刚';
    if (diff < 60) return diff + ' 秒前';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    return Math.floor(diff / 86400) + ' 天前';
  }
  function copyText(text) {
    var done = function () { UI.toast('已复制', 'ok'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallback(); });
        return;
      }
    } catch (e) {}
    fallback();
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      rootEl().appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (err) { UI.toast('复制失败', 'err'); }
      ta.remove();
    }
  }
  function debounce(fn, wait) {
    var timer = 0;
    return function () {
      var args = arguments;
      var self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, wait || 250);
    };
  }
  function qs(value) {
    return Object.keys(value || {}).filter(function (k) {
      var v = value[k];
      return v !== undefined && v !== null && v !== '';
    }).map(function (k) {
      var v = value[k];
      return encodeURIComponent(k) + '=' + encodeURIComponent(typeof v === 'object' ? JSON.stringify(v) : v);
    }).join('&');
  }
  function cookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  // ---------------------------------------------------------------- API 访问
  function csrfToken() {
    var token = '';
    try {
      if (typeof window.vite_public_request_token === 'string') token = window.vite_public_request_token.trim();
    } catch (e) {}
    if (!token) token = cookie('request_token_head') || cookie('request_token') || '';
    if (!token) {
      try {
        if (window.parent && window.parent !== window && window.parent.vite_public_request_token) {
          token = String(window.parent.vite_public_request_token).trim();
        }
      } catch (e) {}
    }
    return token;
  }

  // 统一返回 data；status:false 时抛出带 msg 的错误，供各视图展示原因
  function api(method, params, timeoutMs) {
    if (MOCK) return MockApi.api(method, params || {});
    var body = qs(params || {});
    function attempt(token, retried) {
      var headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
      if (token) headers['x-http-token'] = token;
      var ctl = null;
      var timer = 0;
      try {
        ctl = new AbortController();
        timer = setTimeout(function () { ctl.abort(); }, timeoutMs || 10000);
      } catch (e) { ctl = null; }
      var request;
      try {
        request = fetch('/plugin?action=a&name=' + PLUGIN + '&s=' + encodeURIComponent(method), {
          method: 'POST',
          credentials: 'same-origin',
          headers: headers,
          body: body,
          signal: ctl ? ctl.signal : undefined
        });
      } catch (e) {
        return Promise.reject(new Error('无法发起请求：' + (e.message || e)));
      }
      return request.then(function (res) {
        if (timer) clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      }, function (err) {
        if (timer) clearTimeout(timer);
        throw new Error(err && err.name === 'AbortError' ? '请求超时' : (err.message || '网络错误'));
      }).then(function (res) {
        if (res && res.status === false) {
          var msg = res.msg || '接口返回失败';
          if (!retried && AUTH_ERROR.test(msg)) return attempt(csrfToken(), true);
          var error = new Error(msg);
          if (AUTH_ERROR.test(msg)) error.auth = true;
          throw error;
        }
        return res && res.data !== undefined ? res.data : res;
      });
    }
    return attempt(csrfToken(), false);
  }

  function req(method, params) {
    return api(method, params).then(function (data) {
      return { ok: true, data: data };
    }, function (error) {
      return { ok: false, error: error.message || '请求失败', auth: !!error.auth };
    });
  }
  function need(result, label) {
    if (!result || !result.ok) {
      throw new Error((label || '数据') + '加载失败：' + ((result && result.error) || '未知错误'));
    }
    return result.data;
  }
  function pickDefault(obj, key, fallback) {
    return obj && obj[key] !== undefined && obj[key] !== null ? obj[key] : fallback;
  }

  // ---------------------------------------------------------------- 顶部加载条
  function topLoading(on) {
    state.loading = Math.max(0, state.loading + (on ? 1 : -1));
    var bar = $('#smTopProgress');
    if (bar) bar.classList.toggle('on', state.loading > 0);
  }
  // ---------------------------------------------------------------- 演示数据
  // ?mock=1 时启用：字段与 docs/API.md 完全一致，覆盖 9 个页签的全部交互。
  var Mock = (function () {
    var NOW = Math.floor(Date.now() / 1000);
    var DAY = 86400;
    var store = null;

    function seeded(seed) {
      var s = seed >>> 0;
      return function () {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
      };
    }

    function makeSeries(range) {
      var conf = {
        '5m': { n: 36, step: 10, seed: 11 },
        '1h': { n: 36, step: 100, seed: 22 },
        '6h': { n: 36, step: 600, seed: 33 },
        '24h': { n: 36, step: 2400, seed: 44 }
      };
      var c = conf[range] || conf['1h'];
      var rnd = seeded(c.seed);
      var points = [];
      var qps = 420;
      var tps = 96;
      var conns = 48;
      var hit = 0.996;
      for (var i = 0; i < c.n; i++) {
        qps = Math.max(80, Math.min(980, qps + (rnd() - 0.46) * 90));
        tps = Math.max(8, Math.min(280, tps + (rnd() - 0.48) * 28));
        conns = Math.max(6, Math.min(180, conns + (rnd() - 0.5) * 12));
        hit = Math.min(0.9995, Math.max(0.955, hit + (rnd() - 0.5) * 0.004));
        var ts = NOW - (c.n - 1 - i) * c.step;
        points.push({
          ts: ts,
          qps: Math.round(qps * 10) / 10,
          tps: Math.round(tps * 10) / 10,
          conns: Math.round(conns),
          threads_running: Math.max(1, Math.round(conns / 14 + rnd() * 3)),
          bps_in: Math.round((1.8 + rnd() * 2.6) * 1048576),
          bps_out: Math.round((4.2 + rnd() * 7.8) * 1048576),
          slow: rnd() > 0.82 ? Math.round(rnd() * 4) : 0,
          selects: Math.round(qps * (0.62 + rnd() * 0.3)),
          inserts: Math.round(qps * (0.04 + rnd() * 0.03)),
          updates: Math.round(qps * (0.09 + rnd() * 0.05)),
          deletes: Math.round(qps * (0.01 + rnd() * 0.02)),
          hit_rate: Math.round(hit * 10000) / 10000
        });
      }
      return points;
    }

    function makeDb(name, options) {
      var o = options || {};
      var tables = o.tables || 10;
      var rows = o.rows || 0;
      var size = o.size || 0;
      return {
        name: name,
        charset: o.charset || 'utf8mb4',
        collation: o.collation || 'utf8mb4_0900_ai_ci',
        tables: tables,
        rows: rows,
        size: size,
        data_size: Math.round(size * 0.72),
        index_size: Math.round(size * 0.28),
        engine: o.engine || 'InnoDB',
        system: !!o.system,
        last_updated: o.updated || NOW - 3600
      };
    }

    function tableRow(name, engine, rows, size, comment, collation) {
      return {
        name: name,
        engine: engine || 'InnoDB',
        rows: rows,
        size: size,
        data_size: Math.round(size * 0.7),
        index_size: Math.round(size * 0.3),
        created: NOW - 18 * DAY,
        updated: NOW - Math.round(Math.random() * 6 * 3600),
        collation: collation || 'utf8mb4_0900_ai_ci',
        comment: comment || ''
      };
    }

    function makeUser(user, host, options) {
      var o = options || {};
      return {
        user: user,
        host: host,
        plugin: o.plugin || 'caching_sha2_password',
        locked: !!o.locked,
        expired: !!o.expired,
        has_password: o.has_password !== false,
        ssl_type: o.ssl_type || '',
        is_root: !!o.is_root,
        db_count: o.db_count || 0,
        global_privs: o.global_privs || [],
        last_seen: o.last_seen || NOW - 1800
      };
    }

    function makeBackup(file, options) {
      var o = options || {};
      return {
        file: file,
        path: '/www/server/sql_manager/backups/8.4.13/' + file,
        size: o.size || 0,
        created_at: o.created_at || NOW - 3600,
        type: o.type || 'logical',
        databases: o.databases === undefined ? 'all' : o.databases,
        note: o.note || '',
        sha256: o.sha256 || 'a3f5c9e1d7b84206f6c1d9a8b7e5f4c3d2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7',
        verified: o.verified !== false,
        age_hours: Math.max(0, Math.round((NOW - (o.created_at || NOW - 3600)) / 3600))
      };
    }

    function makeCnf(path, sectionsSpec) {
      var sections = {};
      var order = [];
      var effective = {};
      var line = 1;
      sectionsSpec.forEach(function (group) {
        order.push(group.section);
        sections[group.section] = group.items.map(function (item) {
          var row = {
            key: item[0],
            value: String(item[1]),
            line: line,
            comment: item[2] || ''
          };
          line += 1;
          effective[row.key] = row.value;
          return row;
        });
        line += 2;
      });
      return {
        path: path,
        exists: true,
        sections: sections,
        order: order,
        includes: [],
        effective: effective,
        mtime: NOW - 3 * DAY,
        size: 1842
      };
    }

    function build() {
      var m = {};

      // v1.1.0：单实例 + 面板标准路径（与真实实例字段一致）
      m.versions = [
        {
          v: '8.4.13', series: '8.4', patch: '8.4.13', full_version: '8.4.13',
          status: 'running', running: true, pid: 453596, port: 3306,
          socket: '/tmp/mysql.sock', socket_ready: true,
          datadir: '/www/server/data', basedir: '/www/server/mysql',
          size: 2263709070, lts: true, eol: '2032-04-30', is_eol: false, policy: 'lts',
          origin: 'binary', incomplete: false,
          started_at: NOW - 3 * DAY, uptime: 3 * DAY, dbs: 12, users: 8
        }
      ];

      m.meta = {
        '8.4.13': {
          full_version: '8.4.13', compile_os: 'Linux', compile_machine: 'x86_64',
          compile_options: ['-O3 -fno-semantic-interposition -pipe', 'USE_SSL', 'HAVE_OPENSSL'],
          charset: 'utf8mb4', datadir: '/www/server/data',
          basedir: '/www/server/mysql', tmpdir: '/tmp',
          pid_file: '/www/server/data/mysql.pid',
          socket: '/tmp/mysql.sock', port: 3306
        },
        '9.7.4': {
          full_version: '9.7.4', compile_os: 'Linux', compile_machine: 'x86_64',
          compile_options: ['-O3 -march=native -pipe'], charset: 'utf8mb4',
          datadir: '/www/server/mysql/9.7.4/data', basedir: '/www/server/mysql/9.7.4',
          tmpdir: '/tmp', pid_file: '/www/server/mysql/9.7.4/data/mysql.pid',
          socket: '/www/server/mysql/9.7.4/mysql.sock', port: 3307
        },
        '8.0.46': {
          full_version: '8.0.46', compile_os: 'Linux', compile_machine: 'x86_64',
          compile_options: ['-O2'], charset: 'utf8mb4',
          datadir: '/www/server/mysql/8.0.46/data', basedir: '/www/server/mysql/8.0.46',
          tmpdir: '/tmp', pid_file: '/www/server/mysql/8.0.46/data/mysql.pid',
          socket: '/www/server/mysql/8.0.46/mysql.sock', port: 3308
        }
      };

      m.service = {
        '8.4.13': {
          v: '8.4.13', running: true, pid: 453596, port: 3306,
          socket: '/tmp/mysql.sock', socket_ready: true,
          uptime: 3 * DAY, full_version: '8.4.13', connections: 34, threads_running: 3,
          unit: { name: 'mysqld', enabled: true },
          datadir: '/www/server/data',
          log_error: '/www/server/data/error.log'
        },
        '9.7.4': {
          v: '9.7.4', running: true, pid: 18721, port: 3307,
          socket: '/www/server/mysql/9.7.4/mysql.sock', socket_ready: true,
          uptime: DAY + 7200, full_version: '9.7.4', connections: 6, threads_running: 1,
          unit: { name: 'mysql-9.7.4', enabled: true },
          datadir: '/www/server/mysql/9.7.4/data',
          log_error: '/www/server/mysql/9.7.4/logs/mysql-error.log'
        },
        '8.0.46': {
          v: '8.0.46', running: false, pid: 0, port: 3308,
          socket: '/www/server/mysql/8.0.46/mysql.sock', socket_ready: false,
          uptime: 0, full_version: '8.0.46', connections: 0, threads_running: 0,
          unit: { name: 'mysql-8.0.46', enabled: false },
          datadir: '/www/server/mysql/8.0.46/data',
          log_error: '/www/server/mysql/8.0.46/logs/mysql-error.log'
        }
      };

      m.releases = {
        series: [
          {
            series: '8.0', latest: '8.0.46', lts: true, eol: '2026-04-30', is_eol: true, policy: 'eol',
            support_end: '2025-04-30', release_date: '2018-04-19',
            patches: [
              { patch: '8.0.46', date: '2026-04-21', url: 'https://cdn.mysql.com/archives/mysql-8.0/mysql-8.0.46.tar.xz', sha256: '8c1d4f2a9b7e6c5d4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f', size: 874020864 },
              { patch: '8.0.45', date: '2026-01-20', url: 'https://cdn.mysql.com/archives/mysql-8.0/mysql-8.0.45.tar.xz', sha256: '7b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c', size: 872415232 },
              { patch: '8.0.44', date: '2025-10-21', url: 'https://cdn.mysql.com/archives/mysql-8.0/mysql-8.0.44-linux-glibc2.17-x86_64.tar.xz', sha256: '89c7f650e33c094f4daf75899f39e2c2', size: 870940960 },
              { patch: '8.0.43', date: '2025-07-22', url: 'https://cdn.mysql.com/archives/mysql-8.0/mysql-8.0.43-linux-glibc2.17-x86_64.tar.xz', sha256: 'ccdd49d0a7a5f29027180a042afcc609', size: 870071660 }
            ]
          },
          {
            series: '8.4', latest: '8.4.13', lts: true, eol: '2032-04-30', is_eol: false, policy: 'lts',
            support_end: '2032-04-30', release_date: '2024-04-30',
            patches: [
              { patch: '8.4.13', date: '2026-12-09', url: 'https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.13-linux-glibc2.28-x86_64.tar.xz', sha256: 'a9df9b2879009eb0bfdb9ece3315a3b1', size: 834116500 },
              { patch: '8.4.12', date: '2026-10-15', url: 'https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.12-linux-glibc2.28-x86_64.tar.xz', sha256: 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2', size: 833621824 },
              { patch: '8.4.11', date: '2026-07-16', url: 'https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.11-linux-glibc2.28-x86_64.tar.xz', sha256: 'c5a7dabc8c0d91b5974d2ca43872aeeb', size: 832331100 },
              { patch: '8.4.10', date: '2026-04-16', url: 'https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.10-linux-glibc2.28-x86_64.tar.xz', sha256: '70f4942b84f69ce97dcf175c8e0b7a68', size: 831575468 }
            ]
          },
          {
            series: '9.7', latest: '9.7.4', lts: true, eol: '2034-04-30', is_eol: false, policy: 'lts-new',
            support_end: '2034-04-30', release_date: '2026-04-21',
            patches: [
              { patch: '9.7.4', date: '2026-11-19', url: 'https://cdn.mysql.com/archives/mysql-9.7/mysql-9.7.4-linux-glibc2.28-x86_64.tar.xz', sha256: 'd4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5', size: 902123520 },
              { patch: '9.7.3', date: '2026-08-20', url: 'https://cdn.mysql.com/archives/mysql-9.7/mysql-9.7.3-linux-glibc2.28-x86_64.tar.xz', sha256: 'e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6', size: 900714496 },
              { patch: '9.7.2', date: '2026-07-16', url: 'https://cdn.mysql.com/archives/mysql-9.7/mysql-9.7.2-linux-glibc2.28-x86_64.tar.xz', sha256: 'f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7', size: 899144704 },
              { patch: '9.7.1', date: '2026-05-21', url: 'https://cdn.mysql.com/archives/mysql-9.7/mysql-9.7.1-linux-glibc2.28-x86_64.tar.xz', sha256: 'a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8', size: 897581056 }
            ]
          },
          {
            series: '26.10', latest: '26.10.0', lts: false, eol: '2027-01-20', is_eol: false, policy: 'innovation',
            support_end: '2026-10-20', release_date: '2026-10-20',
            patches: [
              { patch: '26.10.0', date: '2026-10-20', url: 'https://cdn.mysql.com/archives/mysql-26.10/mysql-26.10.0-linux-glibc2.28-x86_64.tar.xz', sha256: 'b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9', size: 910163968 }
            ]
          }
        ],
        fetched_at: NOW - 3600,
        cached: true,
        source: 'dev.mysql.com + cdn.mysql.com 官方 .md5'
      };

      m.methods = [
        {
          id: 'binary', title: '官方二进制',
          desc: '下载 MySQL 官方 tar.xz 解包即用，下载后校验官方 .md5，安装快、可复现，适合绝大多数生产环境。',
          download: 'cdn.mysql.com（官方源）', time_hint: '约 3~8 分钟（含下载）', offline_ok: false
        },
        {
          id: 'source', title: '源码构建',
          desc: '从 MySQL 源码编译，可自定义 CMake 参数与编译优化；适合需要特殊编译选项或官方二进制不可用的版本。',
          download: 'dev.mysql.com（源码包）', time_hint: '约 15~40 分钟', offline_ok: true
        }
      ];

      m.jobs = [
        { job_id: 'sm-install-20261214-0230-a1b2', kind: 'install', ver: '8.4.13', status: 'done', created_at: NOW - 12 * 3600, ended_at: NOW - 12 * 3600 + 320, title: '安装 MySQL 8.4.13（面板标准路径）', progress: 100, phase: 'done' },
        { job_id: 'sm-backup-20261214-0330-c3d4', kind: 'backup', ver: '8.4.13', status: 'done', created_at: NOW - 4 * 3600, ended_at: NOW - 4 * 3600 + 240, title: '每日全量备份（逻辑备份）', progress: 100, phase: 'done' },
        { job_id: 'sm-backup-20261214-1240-g7h8', kind: 'backup', ver: '8.4.13', status: 'running', created_at: NOW - 600, title: '备份所有数据库（逻辑备份）', progress: 62, phase: 'dump' },
        { job_id: 'sm-restore-20261214-0940-i9j0', kind: 'restore', ver: '8.4.13', status: 'cancelled', created_at: NOW - 3 * 3600, ended_at: NOW - 3 * 3600 + 80, title: '恢复 app_stage 到 app_stage_restore', progress: 18, phase: 'import' }
      ];

      m.summary = { running: 1, failed: 0, total: 4 };
      m.observer = { running: true, pid: 41233, interval: 5, last_sample: NOW - 2, points: 856, db_size: 2263709070, retention_days: 30 };
      m.health = {
        score: 86, level: 'warn',
        alerts: [
          { level: 'warn', title: '慢查询日志未开启', detail: 'slow_query_log=0，慢查询无法采集与分析。', fix: '在「配置」页把 slow_query_log 设为 1，long_query_time 设为 1，然后重启服务。' },
          { level: 'warn', title: 'InnoDB 缓冲池偏小', detail: 'innodb_buffer_pool_size 仅 128M，命中率 96.2%，低于 99% 的健康线。', fix: '在「配置」页把 innodb_buffer_pool_size 调整为 12G（约占物理内存 60%）。' }
        ]
      };

      // 面板集成自检（字段兼容 docs/API.md 的内嵌结构与真实后端的扁平 paths 结构）
      m.panel = {
        recognized: true, score: 92, instance: '8.4.13',
        checks: [
          { id: 'basedir', title: '面板程序目录 /www/server/mysql', level: 'ok', detail: '正常', fix: '' },
          { id: 'mysqld', title: 'mysqld 可执行文件', level: 'ok', detail: '正常', fix: '' },
          { id: 'version_pl', title: '版本标记 version.pl', level: 'ok', detail: '正常', fix: '' },
          { id: 'initd', title: '服务脚本 /etc/init.d/mysqld', level: 'ok', detail: '正常', fix: '' },
          { id: 'cnf_socket', title: '/etc/my.cnf 的 socket', level: 'ok', detail: '正常', fix: '' },
          { id: 'cnf_port', title: '/etc/my.cnf 的 port=3306', level: 'ok', detail: '正常', fix: '' },
          { id: 'mysql_root', title: '面板凭据 config.mysql_root', level: 'warn', detail: '面板库中的 root 密码与本实例不一致，面板「数据库」页可能无法登录。', fix: '点击「一键修复」把本实例 root 凭据同步到面板 config.mysql_root。' }
        ],
        paths: {
          basedir: '/www/server/mysql', datadir: '/www/server/data', socket: '/tmp/mysql.sock',
          port: 3306, cnf: '/etc/my.cnf', initd: '/etc/init.d/mysqld',
          version_pl: '/www/server/mysql/version.pl',
          panel_db: '/www/server/panel/data/db/panel.db'
        },
        version_pl: '8.4', panel_mysql_root_set: true,
        evidence: { version_pl_exists: true, initd_exists: true, cnf_exists: true }
      };
      m.dbs = {
        '8.4.13': [
          makeDb('information_schema', { tables: 79, rows: 0, size: 0, engine: 'MEMORY', system: true, charset: 'utf8mb3', collation: 'utf8mb3_general_ci' }),
          makeDb('mysql', { tables: 38, rows: 412, size: 26214400, system: true, engine: 'InnoDB' }),
          makeDb('performance_schema', { tables: 112, rows: 0, size: 0, engine: 'PERFORMANCE_SCHEMA', system: true }),
          makeDb('sys', { tables: 101, rows: 0, size: 0, engine: 'InnoDB', system: true }),
          makeDb('logs_archive', { tables: 6, rows: 48201993, size: 5583372288, updated: NOW - 900 }),
          makeDb('app_prod', { tables: 42, rows: 8420331, size: 7301444403, updated: NOW - 60 }),
          makeDb('analytics', { tables: 18, rows: 22880110, size: 3650722202, updated: NOW - 300 }),
          makeDb('billing', { tables: 24, rows: 3881204, size: 2254857830, updated: NOW - 120 }),
          makeDb('crm', { tables: 56, rows: 1204882, size: 1288490189, updated: NOW - 240 }),
          makeDb('app_stage', { tables: 38, rows: 120443, size: 817889280, updated: NOW - 1800 }),
          makeDb('legacy_erp', { tables: 31, rows: 702119, size: 671088640, charset: 'utf8mb3', collation: 'utf8mb3_general_ci', updated: NOW - 86400 }),
          makeDb('wordpress', { tables: 12, rows: 84220, size: 440401920, updated: NOW - 600 })
        ],
        '9.7.4': [
          makeDb('information_schema', { tables: 80, rows: 0, size: 0, engine: 'MEMORY', system: true, charset: 'utf8mb3', collation: 'utf8mb3_general_ci' }),
          makeDb('mysql', { tables: 40, rows: 188, size: 20971520, system: true }),
          makeDb('performance_schema', { tables: 115, rows: 0, size: 0, engine: 'PERFORMANCE_SCHEMA', system: true }),
          makeDb('sys', { tables: 103, rows: 0, size: 0, engine: 'InnoDB', system: true }),
          makeDb('sandbox', { tables: 9, rows: 42180, size: 146800640, updated: NOW - 7200 })
        ],
        '8.0.46': [
          makeDb('information_schema', { tables: 78, rows: 0, size: 0, engine: 'MEMORY', system: true, charset: 'utf8mb3', collation: 'utf8mb3_general_ci' }),
          makeDb('mysql', { tables: 35, rows: 320, size: 25165824, system: true }),
          makeDb('legacy_archive', { tables: 14, rows: 900114, size: 915406848, updated: NOW - 30 * DAY })
        ]
      };
      m.dbs['8.4.13'].sort(function (a, b) { return b.size - a.size; });

      m.detail = {
        app_prod: [
          tableRow('users', 'InnoDB', 128400, 26214400, '用户账户'),
          tableRow('orders', 'InnoDB', 2841220, 2040109465, '订单主表'),
          tableRow('order_items', 'InnoDB', 6201550, 2576980377, '订单明细'),
          tableRow('payments', 'InnoDB', 981220, 650117120, '支付流水'),
          tableRow('products', 'InnoDB', 84120, 48234496, '商品'),
          tableRow('sessions', 'InnoDB', 194882, 220200960, '会话'),
          tableRow('audit_log', 'InnoDB', 1204882, 356515840, '审计日志'),
          tableRow('coupons', 'InnoDB', 42119, 12582912, '优惠券')
        ]
      };

      m.processes = {
        '8.4.13': [
          { id: 1201, user: 'app_rw', host: '10.0.0.21:51244', db: 'app_prod', command: 'Query', time: 2, state: 'Sending data', info: 'SELECT id, email, created_at FROM users WHERE status = \'active\' ORDER BY id DESC LIMIT 100' },
          { id: 1202, user: 'app_rw', host: '10.0.0.22:49812', db: 'app_prod', command: 'Query', time: 0, state: 'executing', info: 'UPDATE orders SET status = \'paid\' WHERE id = 8842133' },
          { id: 1203, user: 'app_ro', host: '10.0.0.23:60122', db: 'analytics', command: 'Query', time: 8, state: 'Sending data', info: 'SELECT DATE(created_at) d, COUNT(*) c FROM events GROUP BY d ORDER BY d DESC LIMIT 30' },
          { id: 1204, user: 'backup_agent', host: 'localhost', db: 'app_prod', command: 'Query', time: 0, state: 'checking permissions', info: 'SELECT /*!40001 SQL_NO_CACHE */ * FROM orders' },
          { id: 1205, user: 'monitor', host: '10.0.0.5:41660', db: null, command: 'Sleep', time: 14, state: '', info: null },
          { id: 1206, user: 'root', host: 'localhost', db: 'mysql', command: 'Sleep', time: 128, state: '', info: null }
        ],
        '9.7.4': [
          { id: 3301, user: 'sandbox', host: '10.0.0.30:51120', db: 'sandbox', command: 'Query', time: 0, state: 'executing', info: 'INSERT INTO test_runs (name) VALUES (\'bench-42\')' },
          { id: 3302, user: 'root', host: 'localhost', db: 'mysql', command: 'Sleep', time: 42, state: '', info: null }
        ],
        '8.0.46': []
      };

      m.users = {
        '8.4.13': [
          makeUser('root', 'localhost', { is_root: true, db_count: 0, global_privs: ['ALL PRIVILEGES'], last_seen: NOW - 65 }),
          makeUser('root', '127.0.0.1', { is_root: true, db_count: 0, global_privs: ['ALL PRIVILEGES'], last_seen: NOW - 3620 }),
          makeUser('app_rw', '10.0.0.%', { db_count: 3, global_privs: ['PROCESS'], last_seen: NOW - 12 }),
          makeUser('app_ro', '10.0.0.%', { db_count: 5, global_privs: ['PROCESS', 'REPLICATION CLIENT'], last_seen: NOW - 33 }),
          makeUser('backup_agent', 'localhost', { db_count: 6, global_privs: ['SELECT', 'LOCK TABLES', 'SHOW VIEW', 'EVENT', 'TRIGGER', 'PROCESS', 'RELOAD'], last_seen: NOW - 900 }),
          makeUser('monitor', '10.0.0.5', { db_count: 0, global_privs: ['PROCESS', 'REPLICATION CLIENT'], last_seen: NOW - 5 }),
          makeUser('wp_user', 'localhost', { db_count: 1, global_privs: [], last_seen: NOW - 1840 }),
          makeUser('dev_zhang', '%', { plugin: 'mysql_native_password', db_count: 2, global_privs: [], locked: true, expired: true, last_seen: NOW - 7 * DAY })
        ],
        '9.7.4': [
          makeUser('root', 'localhost', { is_root: true, db_count: 0, global_privs: ['ALL PRIVILEGES'], last_seen: NOW - 120 }),
          makeUser('sandbox', '10.0.0.30', { db_count: 1, global_privs: [], last_seen: NOW - 30 })
        ],
        '8.0.46': []
      };

      m.grants = {
        'app_rw@10.0.0.%': {
          global: ['PROCESS'],
          databases: [
            { db: 'app_prod', privs: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
            { db: 'app_stage', privs: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
            { db: 'billing', privs: ['SELECT', 'INSERT', 'UPDATE'] }
          ],
          tables: [],
          resource_limits: { max_connections: 0, max_user_connections: 50 }
        },
        'app_ro@10.0.0.%': {
          global: ['PROCESS', 'REPLICATION CLIENT'],
          databases: [
            { db: 'app_prod', privs: ['SELECT', 'SHOW VIEW'] },
            { db: 'analytics', privs: ['SELECT'] },
            { db: 'billing', privs: ['SELECT'] },
            { db: 'crm', privs: ['SELECT'] },
            { db: 'logs_archive', privs: ['SELECT'] }
          ],
          tables: [],
          resource_limits: {}
        },
        'backup_agent@localhost': {
          global: ['SELECT', 'LOCK TABLES', 'SHOW VIEW', 'EVENT', 'TRIGGER', 'PROCESS', 'RELOAD'],
          databases: 'all',
          tables: [],
          resource_limits: {}
        }
      };
      m.defaultGrants = function () {
        return { global: [], databases: [], tables: [], resource_limits: {} };
      };

      m.privileges = {
        privileges: [
          { name: 'SELECT', level: 'global', title: '读取数据' },
          { name: 'INSERT', level: 'global', title: '插入数据' },
          { name: 'UPDATE', level: 'global', title: '修改数据' },
          { name: 'DELETE', level: 'global', title: '删除数据' },
          { name: 'CREATE', level: 'global', title: '创建库/表' },
          { name: 'DROP', level: 'global', title: '删除库/表' },
          { name: 'ALTER', level: 'global', title: '修改表结构' },
          { name: 'INDEX', level: 'global', title: '创建/删除索引' },
          { name: 'REFERENCES', level: 'global', title: '外键引用' },
          { name: 'CREATE TEMPORARY TABLES', level: 'db', title: '创建临时表' },
          { name: 'LOCK TABLES', level: 'db', title: '锁表' },
          { name: 'EXECUTE', level: 'db', title: '执行存储过程' },
          { name: 'CREATE VIEW', level: 'db', title: '创建视图' },
          { name: 'SHOW VIEW', level: 'db', title: '查看视图定义' },
          { name: 'CREATE ROUTINE', level: 'db', title: '创建存储过程/函数' },
          { name: 'ALTER ROUTINE', level: 'db', title: '修改存储过程/函数' },
          { name: 'TRIGGER', level: 'table', title: '触发器' },
          { name: 'EVENT', level: 'db', title: '定时事件' },
          { name: 'RELOAD', level: 'global', title: '重载权限/日志' },
          { name: 'PROCESS', level: 'global', title: '查看进程列表' },
          { name: 'REPLICATION CLIENT', level: 'global', title: '复制状态' },
          { name: 'REPLICATION SLAVE', level: 'global', title: '复制拉取' },
          { name: 'SHOW DATABASES', level: 'global', title: '列出数据库' },
          { name: 'CREATE USER', level: 'global', title: '创建用户' }
        ],
        presets: [
          { id: 'readonly', title: '只读', privs: ['SELECT', 'SHOW VIEW'] },
          { id: 'readwrite', title: '读写', privs: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'SHOW VIEW'] },
          { id: 'ddl', title: '建表改表', privs: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'ALTER', 'INDEX', 'DROP', 'REFERENCES'] },
          { id: 'all', title: '全部权限', privs: ['ALL PRIVILEGES'] }
        ],
        hosts: ['localhost', '127.0.0.1', '::1', '%', '10.0.0.%', '192.168.%.%']
      };
      m.backups = {
        '8.4.13': [
          makeBackup('mysql-8.4.13-full-20261214-033012.sql.gz', { size: 1975684956, created_at: NOW - 4 * 3600, type: 'logical', databases: 'all', note: '每日全量（cron 03:30）', verified: true }),
          makeBackup('mysql-8.4.13-physical-20261213-020015.tar.zst', { size: 6012954214, created_at: NOW - 28 * 3600, type: 'physical', databases: 'all', note: '物理备份（xtrabackup）', verified: true }),
          makeBackup('app_prod-20261213-120000.sql.gz', { size: 440401920, created_at: NOW - 16 * 3600, type: 'logical', databases: ['app_prod', 'billing'], note: '上线前手动备份', verified: true }),
          makeBackup('mysql-8.4.13-full-20261212-033010.sql.gz', { size: 1939865600, created_at: NOW - 52 * 3600, type: 'logical', databases: 'all', note: '每日全量（cron 03:30）', verified: false }),
          makeBackup('legacy_erp-20261210-231500.sql.gz', { size: 100663296, created_at: NOW - 96 * 3600, type: 'logical', databases: ['legacy_erp'], note: '迁移前归档', verified: true })
        ],
        '9.7.4': [
          makeBackup('mysql-9.7.4-full-20261213-040011.sql.gz', { size: 262144000, created_at: NOW - 30 * 3600, type: 'logical', databases: 'all', note: '每日全量', verified: true })
        ],
        '8.0.46': []
      };
      m.backupDir = '/www/server/sql_manager/backups/8.4.13';

      m.policy = {
        defaults: { cron: '30 3 * * *', keep: 7, type: 'logical', compress: true, retention_days: 30 },
        limits: { max_backups: 50, dir: '/www/server/sql_manager/backups/8.4.13', free_bytes: 193273528320 }
      };
      m.schedules = {
        '8.4.13': {
          enabled: true, cron: '30 3 * * *', keep: 7, type: 'logical', databases: 'all',
          last_run: NOW - 4 * 3600, next_run: NOW + 20 * 3600
        }
      };

      var cnfPath = '/etc/my.cnf';
      m.cnf = {
        '8.4.13': makeCnf(cnfPath, [
          { section: '[client]', items: [
            ['port', 3306], ['socket', '/tmp/mysql.sock']
          ] },
          { section: '[mysqld]', items: [
            ['user', 'mysql'],
            ['server-id', 1],
            ['port', 3306],
            ['bind-address', '0.0.0.0'],
            ['datadir', '/www/server/data'],
            ['socket', '/tmp/mysql.sock'],
            ['pid-file', '/www/server/data/mysql.pid'],
            ['log-error', '/www/server/data/error.log'],
            ['character-set-server', 'utf8mb4'],
            ['collation-server', 'utf8mb4_0900_ai_ci'],
            ['default_authentication_plugin', 'caching_sha2_password'],
            ['max_connections', 151],
            ['innodb_buffer_pool_size', '128M', '# 内存偏小：物理内存 64G 建议 12G~32G'],
            ['innodb_buffer_pool_instances', 1],
            ['innodb_flush_log_at_trx_commit', 1],
            ['innodb_flush_method', 'fsync'],
            ['innodb_io_capacity', 200],
            ['innodb_redo_log_capacity', '100M'],
            ['innodb_lock_wait_timeout', 50],
            ['innodb_file_per_table', 1],
            ['tmp_table_size', '16M'],
            ['max_heap_table_size', '32M', '# 应保持与 tmp_table_size 一致'],
            ['table_open_cache', 4000],
            ['table_definition_cache', 2000],
            ['thread_cache_size', 9],
            ['sort_buffer_size', '256K'],
            ['join_buffer_size', '256K'],
            ['slow_query_log', 0, '# 未开启慢查询日志'],
            ['long_query_time', 2],
            ['skip_name_resolve', 0],
            ['binlog_format', 'ROW'],
            ['log_bin', '/www/server/data/mysql-bin'],
            ['binlog_expire_logs_seconds', 604800],
            ['sql_mode', 'STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'],
            ['time_zone', '+08:00'],
            ['wait_timeout', 28800]
          ] },
          { section: '[mysqldump]', items: [
            ['quick', 'true'], ['max_allowed_packet', '64M'], ['single-transaction', 'true']
          ] },
          { section: '[mysqld_safe]', items: [
            ['log-error', '/www/server/data/error.log'],
            ['pid-file', '/www/server/data/mysql.pid']
          ] }
        ])
      };

      var kb = function (key, title, type, def, range, recommend, brief, tier, doc) {
        return {
          section: 'mysqld', type: type, default: String(def), range: range || '',
          recommend: recommend || '', doc: doc || 'https://dev.mysql.com/doc/refman/8.4/en/server-system-variables.html',
          title: title, brief: brief || '', tier: tier || 'basic'
        };
      };
      m.kb = {
        vars: {
          max_connections: kb('max_connections', '最大连接数', 'num', 151, '1-100000', '按并发峰值 × 每请求连接数估算，PHP 短连接场景 300~1000', '超限会报 Too many connections；配合 thread_cache_size 一起调整。', 'basic'),
          innodb_buffer_pool_size: kb('innodb_buffer_pool_size', 'InnoDB 缓冲池大小', 'size', '134217728', '5242880-', '物理内存的 60%~75%（专用数据库机）；与应用同机降到 40%~50%', '缓存表数据与索引，MySQL 最重要的性能参数。命中率低于 99% 说明偏小。', 'basic', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html#sysvar_innodb_buffer_pool_size'),
          innodb_buffer_pool_instances: kb('innodb_buffer_pool_instances', '缓冲池实例数', 'num', 8, '1-64', '每 1~2GB 缓冲池 1 个实例，8~16 之间收益递减', '多实例降低缓冲池互斥竞争；仅当缓冲池大于 1GB 时生效。', 'adv'),
          innodb_flush_log_at_trx_commit: kb('innodb_flush_log_at_trx_commit', '事务提交刷盘策略', 'enum', 1, '0-2', '1（金融级持久）；允许崩溃丢 1 秒事务可设 2', '1=每次提交 fsync；2=每秒刷盘；0=交给 OS。', 'basic'),
          innodb_flush_method: kb('innodb_flush_method', '刷盘方式', 'enum', 'fsync', 'fsync|O_DSYNC|O_DIRECT|O_DIRECT_NO_FSYNC', 'O_DIRECT（Linux 专用机），避免双缓冲', 'O_DIRECT 绕过 OS 页缓存，降低内存占用与双写开销。', 'basic'),
          innodb_io_capacity: kb('innodb_io_capacity', '后台 IO 能力', 'num', 200, '100-', 'SSD 800~2000；NVMe 4000+；机械盘 200', 'InnoDB 后台刷脏页速率基准，按存储介质设置。', 'adv'),
          innodb_redo_log_capacity: kb('innodb_redo_log_capacity', 'Redo 日志容量', 'size', '104857600', '8388608-', '缓冲池的 25%~50%，高写入负载取大', '8.0.30+ 用单一容量参数替代 innodb_log_file_size。', 'basic'),
          innodb_lock_wait_timeout: kb('innodb_lock_wait_timeout', '行锁等待超时（秒）', 'num', 50, '1-1073741824', '10~30（Web 应用）', '过长导致请求堆积，过短会误伤长事务。', 'adv'),
          innodb_file_per_table: kb('innodb_file_per_table', '独立表空间', 'bool', 1, '0|1', '1（开启）', '每表独立 .ibd，便于回收空间与单表迁移。', 'basic'),
          tmp_table_size: kb('tmp_table_size', '内存临时表上限', 'size', '16777216', '1024-', '32M~128M，且与 max_heap_table_size 相等', '超限转磁盘临时表，影响 GROUP BY / 大排序性能。', 'basic'),
          max_heap_table_size: kb('max_heap_table_size', 'MEMORY 引擎表上限', 'size', '16777216', '16384-', '与 tmp_table_size 保持一致', '同时限制用户创建的 MEMORY 表大小。', 'basic'),
          table_open_cache: kb('table_open_cache', '表缓存', 'num', 4000, '1-524288', '表数量 × 2，4096~16384', '缓存已打开的表句柄，过小会频繁 open/close。', 'adv'),
          thread_cache_size: kb('thread_cache_size', '线程缓存', 'num', 9, '0-16384', 'max_connections 的 1/10，或 64~128', '缓存空闲线程，降低短连接建连开销。', 'adv'),
          sort_buffer_size: kb('sort_buffer_size', '排序缓冲', 'size', '262144', '32768-', '256K~2M，按连接分配，不宜过大', '每个排序连接独占分配，并发高时可能耗尽内存。', 'adv'),
          join_buffer_size: kb('join_buffer_size', 'JOIN 缓冲', 'size', '262144', '128-', '256K~1M', '无索引 JOIN 使用，过大会放大内存占用。', 'adv'),
          slow_query_log: kb('slow_query_log', '慢查询日志', 'bool', 0, '0|1', '1（开启），生产必须', '开启后超过 long_query_time 的语句会被记录。', 'basic'),
          long_query_time: kb('long_query_time', '慢查询阈值（秒）', 'num', 10, '0-31536000', '1~2 秒', 'Web 应用建议 1 秒，数据仓库可放宽。', 'basic'),
          skip_name_resolve: kb('skip_name_resolve', '跳过 DNS 反解', 'bool', 0, '0|1', '1（开启）', '关闭反解可显著降低建连延迟，但授权主机必须用 IP。', 'basic'),
          binlog_expire_logs_seconds: kb('binlog_expire_logs_seconds', 'binlog 保留秒数', 'num', 2592000, '0-4294967295', '604800（7 天）~2592000（30 天）', '按备份周期设置，过短会导致无法做时间点恢复。', 'adv')
        }
      };

      m.profiles = [
        { id: 'oltp-8c16g', title: '生产 OLTP · 8 核 16G', desc: '中小业务主库，读写均衡，缓冲池 10G。', for_series: ['8.0', '8.4', '9.7'], cpu: 8, mem_gb: 16, items: { innodb_buffer_pool_size: '10G', innodb_buffer_pool_instances: '4', max_connections: '500', innodb_io_capacity: '800', slow_query_log: '1', long_query_time: '1' } },
        { id: 'oltp-16c64g', title: '生产 OLTP · 16 核 64G', desc: '主力生产库配置，缓冲池 40G，SSD 优化。', for_series: ['8.4', '9.7'], cpu: 16, mem_gb: 64, items: { innodb_buffer_pool_size: '40G', innodb_buffer_pool_instances: '8', max_connections: '1000', innodb_io_capacity: '2000', innodb_flush_method: 'O_DIRECT', slow_query_log: '1', long_query_time: '1' } },
        { id: 'olap-32c128g', title: '分析型 · 32 核 128G', desc: '报表 / 数仓负载，大缓冲池与临时表。', for_series: ['8.0', '8.4', '9.7'], cpu: 32, mem_gb: 128, items: { innodb_buffer_pool_size: '80G', innodb_buffer_pool_instances: '16', tmp_table_size: '256M', max_heap_table_size: '256M', sort_buffer_size: '4M', join_buffer_size: '4M', slow_query_log: '1', long_query_time: '3' } },
        { id: 'small-2c4g', title: '小站 · 2 核 4G', desc: '个人站 / 测试环境，保守参数，避免 OOM。', for_series: ['8.0', '8.4', '9.7', '26.10'], cpu: 2, mem_gb: 4, items: { innodb_buffer_pool_size: '1G', innodb_buffer_pool_instances: '1', max_connections: '150', innodb_io_capacity: '200', tmp_table_size: '32M', max_heap_table_size: '32M' } }
      ];

      m.diagnose = {
        score: 78,
        checks: [
          { id: 'buffer_pool', title: 'InnoDB 缓冲池偏小', level: 'warn', detail: 'innodb_buffer_pool_size 当前 128M，实测命中率 96.2%；专用数据库机建议为物理内存的 60%~75%。', fix: { key: 'innodb_buffer_pool_size', value: '12G', reason: '约为 64G 物理内存的 60%，可显著提升命中率' } },
          { id: 'slow_query_log', title: '慢查询日志未开启', level: 'risk', detail: 'slow_query_log = 0，无法定位慢 SQL；线上出现性能问题时会失去最重要的排查依据。', fix: { key: 'slow_query_log', value: '1', reason: '开启慢查询日志，配合 long_query_time=1' } },
          { id: 'long_query_time', title: '慢查询阈值偏高', level: 'warn', detail: 'long_query_time = 2 秒，会漏掉 1~2 秒的慢查询；Web 业务通常建议 1 秒。', fix: { key: 'long_query_time', value: '1', reason: '缩短采集阈值，提前发现慢 SQL' } },
          { id: 'max_connections', title: '最大连接数偏低', level: 'warn', detail: 'max_connections = 151，当前峰值连接 34，但促销期间容易触顶（Too many connections）。', fix: { key: 'max_connections', value: '500', reason: '结合 thread_cache_size=64 使用' } },
          { id: 'tmp_table_size', title: '临时表参数不一致', level: 'warn', detail: 'tmp_table_size=16M 与 max_heap_table_size=32M 不一致，内存临时表行为难以预期。', fix: { key: 'max_heap_table_size', value: '64M', reason: '与 tmp_table_size 保持一致（同时把 tmp_table_size 调到 64M）' } },
          { id: 'skip_name_resolve', title: '未跳过 DNS 反解', level: 'warn', detail: 'skip_name_resolve=0，客户端建连时会做反向解析，IP 较多时建连延迟明显。', fix: { key: 'skip_name_resolve', value: '1', reason: '授权主机全部使用 IP 后即可开启' } },
          { id: 'flush_commit', title: '事务刷盘策略安全', level: 'ok', detail: 'innodb_flush_log_at_trx_commit=1，满足金融级持久化要求。', fix: null },
          { id: 'redo', title: 'Redo 日志容量合理', level: 'ok', detail: 'innodb_redo_log_capacity=100M，低写入负载下够用；写入峰值高时建议提升到 1G。', fix: null }
        ]
      };

      m.snapshots = {
        '8.4.13': [
          { id: '20261214-101500', file: '/www/server/sql_manager/snapshots/8.4.13/my.cnf.20261214-101500', created_at: NOW - 9000, note: '保存前自动快照：调整缓冲池与慢查询', size: 1842 },
          { id: '20261213-164200', file: '/www/server/sql_manager/snapshots/8.4.13/my.cnf.20261213-164200', created_at: NOW - 76000, note: '应用预设：生产 OLTP · 16 核 64G', size: 1798 },
          { id: '20261212-093300', file: '/www/server/sql_manager/snapshots/8.4.13/my.cnf.20261212-093300', created_at: NOW - 190000, note: '手动快照（升级前）', size: 1755 },
          { id: '20261210-220100', file: '/www/server/sql_manager/snapshots/8.4.13/my.cnf.20261210-220100', created_at: NOW - 360000, note: '首次纳管', size: 1688 }
        ]
      };

      m.runtime = {
        vars: {
          version: '8.4.13', version_comment: 'MySQL Community Server - GPL',
          max_connections: '151', max_used_connections: '58', threads_connected: '34', threads_running: '3',
          uptime: String(3 * DAY), questions: '18492011', slow_queries: '0',
          innodb_buffer_pool_size: '134217728', innodb_buffer_pool_read_requests: '1884209933',
          innodb_buffer_pool_reads: '71820900', innodb_buffer_pool_hit_rate: '96.2%',
          innodb_redo_log_capacity: '104857600', innodb_io_capacity: '200',
          max_allowed_packet: '67108864', sort_buffer_size: '262144', join_buffer_size: '262144',
          tmp_table_size: '16777216', max_heap_table_size: '33554432',
          wait_timeout: '28800', long_query_time: '2.000000', slow_query_log: 'OFF',
          binlog_format: 'ROW', log_bin: 'ON', character_set_server: 'utf8mb4',
          collation_server: 'utf8mb4_0900_ai_ci', read_only: 'OFF', super_read_only: 'OFF'
        }
      };
      m.monitorStatus = {
        observer: { running: true, pid: 41233, interval: 5, last_sample: NOW - 2, points: 17280, db_size: 7516192768, retention_days: 30 },
        enabled: true
      };
      m.innodb = {
        sections: {
          buffer_pool: {
            '缓冲池总大小': '8.00 GiB', '使用中': '7.62 GiB', '脏页占比': '3.42%',
            '命中率': '99.87%', '预读数/秒': '1,204', 'LRU 深度': '68%'
          },
          io: {
            '读取次数/秒': '1,204', '写入次数/秒': '876', 'OS 读吞吐': '12.4 MB/s',
            'OS 写吞吐': '8.1 MB/s', 'fsync/秒': '312', '挂起 IO': '0'
          },
          locks: {
            '等待中的行锁': '0', '当前等待': '0', '平均等待': '0 ms',
            '事务等待': '0', '锁争用率': '0.01%'
          },
          rows: {
            '读行/秒': '18.4k', '改行/秒': '2.3k', '删除行/秒': '120',
            '插入行/秒': '1.1k', '更新行/秒': '2.2k', '事务/秒': '96'
          }
        },
        raw_excerpt: [
          '=====================================',
          '2026-12-14 13:20:11 0x7f5e2c1a2700 INNODB MONITOR OUTPUT',
          '=====================================',
          'Per second averages calculated from the last 30 seconds',
          '-----------------',
          'BACKGROUND THREAD',
          '-----------------',
          'srv_master_thread loops: 1284020 srv_active, 0 srv_shutdown, 92110 srv_idle',
          '--------',
          'SEMAPHORES',
          '--------',
          'OS WAIT ARRAY INFO: reservation count 1849201, signal count 1204882',
          '--------',
          'BUFFER POOL AND MEMORY',
          '----------------------',
          'Total large memory allocated 8589934592',
          'Dictionary memory allocated 4201188',
          'Buffer pool size   524288',
          'Free buffers       4096',
          'Database pages     512884',
          'Modified db pages  17552',
          'Buffer pool hit rate 998 / 1000, young-making rate 3 / 1000',
          'Pages read 71820900, created 184920, written 1204882',
          '---',
          'ROW OPERATIONS',
          '---',
          'Number of rows inserted 18492011, updated 42011882, deleted 1204882, read 884201112',
          '0.00 inserts/s, 2.20 updates/s, 0.12 deletes/s, 18.40 reads/s',
          '============================',
          'END OF INNODB MONITOR OUTPUT',
          '============================'
        ].join('\n')
      };
      m.monitorDiagnose = {
        score: 82,
        checks: [
          { id: 'observer', title: '采集器运行正常', level: 'ok', detail: '每 5 秒采样一次，最近一次 2 秒前；保留 30 天。', fix: null },
          { id: 'slow_log', title: '慢查询采集不完整', level: 'warn', detail: 'slow_query_log=0，慢查询只能依赖 performance_schema 推算，建议开启慢日志。', fix: '配置页开启 slow_query_log=1，long_query_time=1' },
          { id: 'buffer_pool', title: '缓冲池命中率 99.87%', level: 'ok', detail: '命中率高于 99%，缓冲池容量与业务负载匹配。', fix: null },
          { id: 'connections', title: '连接数峰值接近上限的 23%', level: 'ok', detail: '当前峰值 34，max_connections=151，余量充足。', fix: null },
          { id: 'binlog', title: 'binlog 保留 7 天', level: 'warn', detail: 'binlog_expire_logs_seconds=604800，若每日全量备份失败，可恢复窗口只有 7 天。', fix: '把 binlog_expire_logs_seconds 调整为 1209600（14 天）' },
          { id: 'replication', title: '复制链路可用', level: 'ok', detail: '1 个从库 IO/SQL 线程均正常，延迟 0 秒。', fix: null }
        ]
      };
      m.replication = {
        configured: true,
        replicas: [
          { id: 'replica-1', host: '10.0.0.18', port: 3306, io_running: true, sql_running: true, delay_seconds: 0, last_error: '', last_heartbeat: NOW - 1 },
          { id: 'replica-2', host: '10.0.0.19', port: 3306, io_running: true, sql_running: false, delay_seconds: 125, last_error: 'Duplicate entry 8842133 for key PRIMARY', last_heartbeat: NOW - 125 }
        ],
        master: { file: 'mysql-bin.000042', pos: 1948573 }
      };
      function stamp(secondsAgo) {
        var d = new Date((NOW - secondsAgo) * 1000);
        var p = function (n) { return (n < 10 ? '0' : '') + n; };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
          p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
      }

      var slowQueries = [
        'SELECT o.id, o.user_id, u.email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.status = ? ORDER BY o.created_at DESC LIMIT 100',
        'SELECT DATE(created_at) AS d, COUNT(*) AS c FROM events WHERE created_at > ? GROUP BY d ORDER BY d DESC',
        'UPDATE orders SET status = ?, updated_at = NOW() WHERE id IN (SELECT id FROM tmp_order_batch)',
        'SELECT COUNT(*) FROM audit_log WHERE created_at BETWEEN ? AND ? AND action = ?',
        'SELECT p.id, p.title, SUM(oi.qty) AS sold FROM products p JOIN order_items oi ON oi.product_id = p.id GROUP BY p.id ORDER BY sold DESC LIMIT 20',
        'SELECT * FROM sessions WHERE user_id = ? AND expires_at > NOW() ORDER BY last_seen DESC',
        'SELECT c.id, c.name, COUNT(o.id) FROM crm_contacts c LEFT JOIN crm_deals o ON o.contact_id = c.id GROUP BY c.id',
        'DELETE FROM audit_log WHERE created_at < DATE_SUB(NOW(), INTERVAL 90 DAY) LIMIT 50000'
      ];
      var slowLogLines = [];
      var slowToolLines = [];
      for (var si = 0; si < 20; si++) {
        var qt = (0.8 + (si % 9) * 0.42).toFixed(3);
        var at = stamp(120 + si * 37);
        slowLogLines.push('# Time: ' + at + "." + (100000 + si * 137) + '+08:00');
        slowLogLines.push('# User@Host: app_rw[app_rw] @ 10.0.0.' + (21 + (si % 3)) + ' []  Id: ' + (1200 + si));
        slowLogLines.push('# Query_time: ' + qt + '  Lock_time: 0.000' + (100 + si) + ' Rows_sent: ' + (10 + si * 7) + '  Rows_examined: ' + (1200 + si * 233));
        slowLogLines.push('SET timestamp=' + (NOW - 120 - si * 37) + ';');
        slowLogLines.push(slowQueries[si % slowQueries.length] + ';');
        slowLogLines.push('');
        slowToolLines.push('Query_time: ' + qt + '  Rows_sent: ' + (10 + si * 7) + '  Rows_examined: ' + (1200 + si * 233) + '  ' + at + '  app_rw@10.0.0.' + (21 + (si % 3)) + '  app_prod');
        slowToolLines.push('  ' + slowQueries[si % slowQueries.length]);
      }

      var errorMessages = [
        '[Note] [MY-010949] [Server] Server initialized, ready for connections.',
        '[Note] [MY-013576] [InnoDB] InnoDB initialization has started.',
        '[Warning] [MY-010055] [Server] IP address 10.0.0.77 could not be resolved; assuming it is not a host name.',
        '[Note] [MY-012922] [InnoDB] Waiting for purge to start',
        '[Warning] [MY-013360] [Server] Plugin mysql_native_password reported: mysql_native_password is deprecated and will be removed in a future release.',
        '[Note] [MY-010001] [Server] /www/server/mysql/bin/mysqld (mysqld 8.4.13) starting as process 453596',
        '[Note] [MY-012896] [InnoDB] The log sequence number 18492033110 in the system tablespace is ahead of the flushed log sequence number.',
        '[ERROR] [MY-012592] [InnoDB] Operating system error number 13 in a file operation.',
        '[Warning] [MY-012639] [InnoDB] The error means mysqld does not have the access rights to the directory.',
        '[Note] [MY-012486] [InnoDB] Page cleaner thread 1 starting with priority 0',
        '[Note] [MY-010914] [Server] Got signal 0 to reload. Reloading GRANT tables.',
        '[Warning] [MY-011825] [InnoDB] Cannot find checkpoint record at LSN (1,18492033110)',
        '[Note] [MY-013577] [InnoDB] InnoDB initialization has ended.',
        '[Note] [MY-010931] [Server] Starting with 8.4.13, the deprecated mysql_native_password plugin is disabled by default.',
        '[Warning] [MY-010068] [Server] CA certificate ca.pem is self signed.',
        '[Note] [MY-013180] [Server] Aborting connection 1203 to 10.0.0.23: max_allowed_packet exceeded',
        '[ERROR] [MY-012574] [InnoDB] Unable to lock ./ibdata1 error: 11',
        '[Note] [MY-011825] [InnoDB] Starting shutdown...',
        '[Note] [MY-010113] [Server] /www/server/mysql/8.4.13/bin/mysqld: ready for connections. Version: 8.4.13  socket: /tmp/mysql.sock  port: 3306',
        '[Warning] [MY-012681] [InnoDB] Page cleaner took 1326ms to flush 100 pages',
        '[Note] [MY-011825] [InnoDB] Purge done for trx n:o < 18492032160 undo n:o < 0 state: running',
        '[Warning] [MY-012681] [InnoDB] Page cleaner took 902ms to flush 120 pages',
        '[Note] [MY-010914] [Server] Got signal 0 to reload. Reloading GRANT tables.',
        '[Warning] [MY-013360] [Server] Plugin mysql_native_password reported: mysql_native_password is deprecated.',
        '[Note] [MY-010113] [Server] ready for connections.',
        '[ERROR] [MY-012592] [InnoDB] Operating system error number 13 in a file operation.',
        '[Warning] [MY-012639] [InnoDB] The error means mysqld does not have the access rights to the directory.',
        '[Note] [MY-012486] [InnoDB] Page cleaner thread 2 starting with priority 0',
        '[Warning] [MY-010055] [Server] IP address 10.0.0.88 could not be resolved.',
        '[Note] [MY-013577] [InnoDB] InnoDB initialization has ended.',
        '[Note] [MY-010931] [Server] Starting with 8.4.13, the deprecated mysql_native_password plugin is disabled by default.',
        '[Warning] [MY-010068] [Server] CA certificate ca.pem is self signed.',
        '[Note] [MY-013180] [Server] Aborting connection 1210 to 10.0.0.24: max_allowed_packet exceeded',
        '[Note] [MY-011825] [InnoDB] Starting shutdown...',
        '[Note] [MY-010113] [Server] ready for connections.',
        '[Warning] [MY-012681] [InnoDB] Page cleaner took 1104ms to flush 100 pages',
        '[Note] [MY-011825] [InnoDB] Purge done for trx n:o < 18492032160 undo n:o < 0 state: running',
        '[Note] [MY-010914] [Server] Got signal 0 to reload. Reloading GRANT tables.',
        '[ERROR] [MY-012592] [InnoDB] Operating system error number 13 in a file operation.',
        '[Note] [MY-013577] [InnoDB] InnoDB initialization has ended.'
      ];
      var errorLines = errorMessages.map(function (msg, i) {
        var level = msg.slice(1, msg.indexOf(']'));
        var clean = msg.replace(/^\[[^\]]+\] /, '');
        return stamp(3600 - i * 73) + ' ' + (453596 + (i > 18 ? 1 : 0)) + ' [' + level + '] ' + clean;
      });
      var generalLines = [];
      for (var gi = 0; gi < 18; gi++) {
        generalLines.push(stamp(2400 + gi * 41) + ' ' + (1200 + gi) + ' Query app_rw@10.0.0.21 on app_prod SELECT id, email FROM users WHERE id = ' + (1000 + gi));
      }
      var binlogLines = [
        '/*!50530 SET @@SESSION.PSEUDO_SLAVE_MODE=1*/;',
        '/*!40019 SET @@SESSION.max_insert_delayed_threads=0*/;',
        '/*!50003 SET @OLD_COMPLETION_TYPE=@@COMPLETION_TYPE,COMPLETION_TYPE=0*/;',
        'DELIMITER /*!*/;',
        '# at 4',
        '#261214 13:18:02 server id 1  end_log_pos 126 CRC32 0x8a1b2c3d Start: binlog v 4, server v 8.4.13 created 20261214 13:18:02',
        '# at 126',
        '#261214 13:18:05 server id 1  end_log_pos 312 CRC32 0x1f2e3d4c Query thread_id=1201 exec_time=0 error_code=0',
        'SET TIMESTAMP=1765689485/*!*/;',
        'BEGIN/*!*/;',
        '# at 312',
        '#261214 13:18:05 server id 1  end_log_pos 480 CRC32 0x2b3c4d5e Table_map: app_prod.orders mapped to number 108',
        '### UPDATE app_prod.orders',
        '### WHERE',
        '###   @1=8842133',
        '###   @2=pending',
        '### SET',
        '###   @2=paid',
        '# at 480',
        '#261214 13:18:05 server id 1  end_log_pos 620 CRC32 0x3c4d5e6f Xid = 884201',
        'COMMIT/*!*/;',
        '# at 620',
        '# End of log file',
        'ROLLBACK /* added by mysqlbinlog */;',
        '/*!50003 SET COMPLETION_TYPE=@OLD_COMPLETION_TYPE*/;'
      ];

      function logFiles(root, opts) {
        var o = opts || {};
        return [
          { kind: 'error', path: root + '/error.log', size: o.errorSize || 2412544, mtime: NOW - 180, exists: o.errorExists !== false },
          { kind: 'slow', path: root + '/slow.log', size: o.slowExists === false ? 0 : (o.slowSize || 13421772), mtime: o.slowExists === false ? 0 : NOW - 420, exists: o.slowExists !== false },
          { kind: 'general', path: root + '/general.log', size: 0, mtime: 0, exists: false }
        ];
      }

      m.logs = {
        '8.4.13': {
          dir: '/www/server/data',
          files: logFiles('/www/server/data'),
          binlogs: [
            { name: 'mysql-bin.000001', size: 181 },
            { name: 'mysql-bin.000002', size: 53470 }
          ],
          tails: { error: errorLines, slow: slowLogLines, general: generalLines, binlog: binlogLines }
        },
        '9.7.4': {
          dir: '/www/server/mysql/9.7.4/logs',
          files: logFiles('/www/server/mysql/9.7.4', { errorSize: 823412, slowSize: 3212044 }),
          tails: {
            error: errorLines.slice(0, 26).map(function (line) { return line.replace('21044', '18721').replace('8.4.13', '9.7.4'); }),
            slow: slowLogLines.slice(0, 24),
            general: [],
            binlog: binlogLines.slice(0, 18).map(function (line) { return line.replace('8.4.13', '9.7.4'); })
          }
        },
        '8.0.46': {
          dir: '/www/server/mysql/8.0.46/logs',
          files: logFiles('/www/server/mysql/8.0.46', { errorSize: 6710886, slowExists: false, binlogExists: false }),
          tails: { error: errorLines.slice(0, 12), slow: [], general: [], binlog: [] }
        }
      };

      m.slowTool = { path: '/www/server/data/slow.log', lines: slowToolLines };

      m.runtimeSet = function (key, value) {
        var old = m.runtime.vars[key];
        m.runtime.vars[key] = String(value);
        return { key: key, old: old == null ? '' : old, value: String(value) };
      };

      return m;
    }

    function get() {
      if (!store) {
        store = build();
        if (FRESH) {
          // 演示「未安装」：只保留面板/版本目录等静态信息，安装向导可完整走一遍
          store.versions = [];
          store.jobs = [];
          store.summary = { running: 0, failed: 0, total: 0 };
          store.health = { score: 100, level: 'idle', alerts: [] };
          store.panel.recognized = false;
          store.panel.score = 0;
          store.panel.instance = '';
          store.panel.version_pl = '';
          store.panel.panel_mysql_root_set = false;
          store.panel.checks = [
            { id: 'basedir', title: '面板程序目录 /www/server/mysql', level: 'warn', detail: '目录不存在（尚未安装）', fix: '安装 MySQL 后自动创建并接管。' },
            { id: 'version_pl', title: '版本标记 version.pl', level: 'warn', detail: '未检测到 /www/server/mysql/version.pl', fix: '安装完成后自动写入。' },
            { id: 'initd', title: '服务脚本 /etc/init.d/mysqld', level: 'warn', detail: '未检测到启动脚本', fix: '安装完成后自动生成。' },
            { id: 'mysql_root', title: '面板凭据 config.mysql_root', level: 'warn', detail: '面板尚未记录 root 凭据', fix: '安装完成后自动写入。' }
          ];
        }
      }
      return store;
    }

    return { get: get, NOW: NOW, makeSeries: makeSeries };
  })();
  // ---------------------------------------------------------------- 演示 API
  var MockApi = (function () {
    var m = null;
    var jobSeq = 0;
    var PHASES = {
      install: [[10, 'prepare'], [40, 'download'], [55, 'verify'], [72, 'extract'], [88, 'initdb'], [99, 'start'], [100, 'done']],
      build: [[8, 'prepare'], [18, 'deps'], [32, 'download'], [48, 'configure'], [82, 'make'], [94, 'install'], [100, 'done']],
      backup: [[15, 'prepare'], [62, 'dump'], [82, 'compress'], [95, 'checksum'], [100, 'done']],
      restore: [[12, 'prepare'], [35, 'extract'], [92, 'import'], [100, 'done']],
      uninstall: [[20, 'prepare'], [60, 'stop'], [85, 'remove'], [100, 'done']]
    };
    var JOB_TITLES = { install: '安装 MySQL', build: '源码构建 MySQL', backup: '备份数据库', restore: '恢复备份', uninstall: '卸载 MySQL' };

    function getM() {
      if (!m) m = Mock.get();
      return m;
    }
    function clone(value) { return JSON.parse(JSON.stringify(value)); }
    function now() { return Math.floor(Date.now() / 1000); }
    function versionOf(ver) {
      var list = getM().versions;
      for (var i = 0; i < list.length; i++) if (list[i].v === ver) return list[i];
      return null;
    }
    // 单实例：ver 参数可省略，缺省即当前实例
    function currentVersion() {
      var list = getM().versions;
      return list && list.length ? list[0].v : null;
    }
    function instanceOf() {
      var list = getM().versions;
      return list && list.length ? list[0] : null;
    }
    function verOf(p) { return (p && p.ver) || currentVersion(); }
    function withUptime(v) {
      var c = clone(v);
      c.uptime = (c.running || c.status === 'running') ? Math.max(0, now() - Number(c.started_at || 0)) : 0;
      return c;
    }
    function jobsSorted() {
      return getM().jobs.slice().sort(function (a, b) { return Number(b.created_at || 0) - Number(a.created_at || 0); });
    }
    function jobBy(id) {
      var list = getM().jobs;
      for (var i = 0; i < list.length; i++) if (list[i].job_id === id) return list[i];
      return null;
    }
    function phaseFor(kind, progress) {
      var steps = PHASES[kind] || PHASES.install;
      for (var i = 0; i < steps.length; i++) if (progress < steps[i][0]) return steps[i][1];
      return steps[steps.length - 1][1];
    }
    function pushLog(job, line) {
      if (!job.logs) job.logs = [];
      job.logs.push(line);
      if (job.logs.length > 240) job.logs = job.logs.slice(-200);
    }
    function timeStamp() {
      var d = new Date();
      var p = function (n) { return (n < 10 ? '0' : '') + n; };
      return '[' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '] ';
    }
    function seedLogs(job) {
      if (job.logs) return;
      job.logs = [];
      var p = timeStamp();
      var method = job.meta && job.meta.method === 'source' ? '源码构建' : '官方二进制';
      var base = (job.meta && job.meta.basedir) || ('/www/server/mysql/' + job.ver);
      var texts = {
        install: ['开始安装 MySQL ' + (job.target_patch || job.ver) + '（' + method + '）', '检查磁盘空间与端口占用…', '创建目录 ' + base],
        build: ['开始源码构建 MySQL ' + (job.target_patch || job.ver), '补全构建依赖（cmake / gcc / bison）…', '下载源码包…'],
        backup: ['开始备份所有数据库（逻辑备份）', '导出 ' + job.ver + ' 全库结构与数据…', '压缩并计算校验和…'],
        restore: ['开始恢复备份', '校验备份文件完整性…', '导入表结构与数据…'],
        uninstall: ['开始卸载 MySQL ' + job.ver, '停止服务并检查文件占用…', '清理安装目录…']
      };
      var list = texts[job.kind] || ['任务开始'];
      var upto = Math.min(list.length, Math.max(1, Math.ceil((job.progress || 0) / 34)));
      for (var i = 0; i < upto; i++) pushLog(job, p + list[i]);
    }
    function startJob(kind, ver, extra) {
      var mc = getM();
      jobSeq += 1;
      var id = 'sm-' + kind + '-' + new Date().getTime().toString(36) + '-' + jobSeq;
      var job = {
        job_id: id, kind: kind, ver: ver, status: 'running',
        created_at: now(),
        title: (extra && extra.title) || ((JOB_TITLES[kind] || '任务') + ' ' + ver),
        progress: 2, phase: 'prepare', meta: (extra && extra.meta) || {},
        target_patch: (extra && extra.patch) || ver, logs: []
      };
      seedLogs(job);
      mc.jobs.unshift(job);
      return job;
    }
    function finishJob(job) {
      job.status = 'done';
      job.phase = 'done';
      job.progress = 100;
      job.ended_at = now();
      var mc = getM();
      if (job.kind === 'install' || job.kind === 'build') {
        // 单实例：安装完成后只保留这一个实例，并接管面板标准路径
        var patch = job.target_patch || job.ver || '8.4.13';
        mc.versions = [{
          v: patch, series: '8.4', patch: patch, full_version: patch,
          status: 'stopped', running: false, pid: 0, port: 3306,
          socket: '/tmp/mysql.sock', socket_ready: false,
          datadir: '/www/server/data', basedir: '/www/server/mysql',
          size: 0, lts: true, eol: '2032-04-30', is_eol: false, policy: 'lts',
          origin: job.kind === 'build' ? 'source' : 'binary',
          incomplete: false, started_at: 0, uptime: 0, dbs: 0, users: 0
        }];
        mc.service[patch] = {
          v: patch, running: false, pid: 0, port: 3306, socket: '/tmp/mysql.sock', socket_ready: false,
          uptime: 0, full_version: patch, connections: 0, threads_running: 0,
          unit: { name: 'mysqld', enabled: false }, datadir: '/www/server/data',
          log_error: '/www/server/data/error.log'
        };
        mc.panel.recognized = true;
        mc.panel.instance = patch;
        mc.panel.version_pl = '8.4';
        mc.panel.panel_mysql_root_set = true;
      }
      if (job.kind === 'backup') {
        var stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
        var file = 'mysql-' + job.ver + '-manual-' + stamp + '.sql.gz';
        mc.backups[job.ver] = mc.backups[job.ver] || [];
        mc.backups[job.ver].unshift({
          file: file, path: '/www/server/sql_manager/backups/' + job.ver + '/' + file,
          size: 209715200, created_at: now(), type: 'logical', databases: 'all', note: '手动备份（演示）',
          sha256: 'demo-checksum-' + stamp, verified: false, age_hours: 0
        });
      }
    }
    function tickJob(job) {
      if (!job || job.status !== 'running') return;
      job.progress = Math.min(100, (job.progress || 0) + 6);
      job.phase = phaseFor(job.kind, job.progress);
      var p = timeStamp();
      if (job.kind === 'backup') pushLog(job, p + '写入备份文件… ' + job.progress + '%');
      else if (job.kind === 'restore') pushLog(job, p + '导入数据… ' + job.progress + '%');
      else if (job.kind === 'build') pushLog(job, p + '编译阶段 ' + job.phase + '（' + job.progress + '%）');
      else pushLog(job, p + '安装阶段 ' + job.phase + '（' + job.progress + '%）');
      if (job.progress >= 100) finishJob(job);
    }
    function stateOf(job) {
      return {
        status: job.status, phase: job.phase, progress: Math.round(job.progress || 0),
        message: job.status === 'done' ? '任务完成' : (job.status === 'failed' ? (job.error || '任务失败') : '正在执行 ' + job.phase),
        error: job.error || '', pid: job.status === 'running' ? 41233 : 0,
        started_at: job.created_at, ended_at: job.ended_at || 0
      };
    }

    var H = {};

    H.ping = function () {
      return { pong: true, panel: '宝塔面板（演示）', mysql_root: '/www/server/mysql', data: '/www/server/sql_manager', gevent_safe: true, version: '1.0.0' };
    };
    H.get_env = function () {
      return {
        plugin: { name: 'sql_manager', version: '1.0.0', path: '/www/server/panel/plugin/sql_manager' },
        panel: { path: '/www/server/panel', python: '3.12.3' },
        mysql: { root: '/www/server/mysql', installed: true, client: '/usr/bin/mysql' },
        data: { root: '/www/server/sql_manager', registry: '/www/server/sql_manager/registry.json', managed: getM().versions.length },
        observer: { running: true, pid: 41233, last_sample: now() - 2 },
        host: { cpu: 16, mem: 68719476736, disk: 214748364800, distro: 'Debian 12', kernel: '6.8.0-51-generic' }
      };
    };
    H.versions = function () {
      var mc = getM();
      var list = mc.versions.map(withUptime);
      return {
        errors: [], versions: list, count: list.length,
        instance: list[0] || null, single_instance: true,
        panel: {
          recognized: !!mc.panel.recognized,
          checks: { basedir: true, mysqld: true, version_pl: !!mc.panel.version_pl, initd: true, cnf_socket: true, cnf_port: true, mysql_root: !!mc.panel.panel_mysql_root_set },
          record: { v: list[0] ? list[0].v : '', port: 3306, root_user: 'root' }
        },
        registry: { schema: 2, managed: list.length }
      };
    };
    H.version_detail = function (p) {
      var mc = getM();
      var v = p.ver;
      var found = versionOf(v);
      if (!found) throw new Error('版本不存在：' + v);
      var cnf = mc.cnf[v];
      return {
        v: v, meta: mc.meta[v], service: mc.service[v], registry: { managed: true, origin: found.origin },
        manifest: { created_at: found.started_at, method: found.origin, incomplete: found.incomplete },
        cnf: { path: (cnf && cnf.path) || '', lines: cnf ? 42 : 0 }
      };
    };
    H.get_overview = function () {
      var mc = getM();
      var inst = instanceOf();
      var list = inst ? [withUptime(inst)] : [];
      var runningJobs = 0;
      var failedJobs = 0;
      mc.jobs.forEach(function (j) { if (j.status === 'running') runningJobs++; if (j.status === 'failed') failedJobs++; });
      return {
        versions: list, instance: list[0] || null, count: list.length,
        running: list.length && (list[0].running || list[0].status === 'running') ? 1 : 0,
        jobs: jobsSorted().slice(0, 5),
        summary: { running: runningJobs, failed: failedJobs, total: mc.jobs.length },
        observer: mc.observer,
        health: inst ? mc.health : { score: 100, level: 'idle', alerts: [] }
      };
    };
    H.panel_status = function () { return clone(getM().panel); };
    H.panel_repair = function () {
      var mc = getM();
      mc.panel.recognized = true;
      mc.panel.score = 100;
      mc.panel.instance = currentVersion() || '';
      mc.panel.version_pl = currentVersion() ? '8.4' : '';
      mc.panel.panel_mysql_root_set = !!currentVersion();
      mc.panel.checks = (mc.panel.checks || []).map(function (c) {
        return { id: c.id, title: c.title, level: 'ok', detail: '正常', fix: '' };
      });
      return {
        fixed: ['/www/server/mysql/version.pl', '/etc/init.d/mysqld', 'config.mysql_root'],
        recognized: true,
        checks: { basedir: true, mysqld: true, version_pl: true, initd: true, cnf_socket: true, cnf_port: true, mysql_root: true }
      };
    };
    H.releases = function () {
      var r = getM().releases;
      return { series: clone(r.series), fetched_at: r.fetched_at, cached: true, source: r.source };
    };
    H.releases_refresh = function () {
      var r = getM().releases;
      r.fetched_at = now();
      return { series: clone(r.series), fetched_at: r.fetched_at, cached: false, source: r.source };
    };
    H.install_methods = function () { return { methods: clone(getM().methods) }; };

    H.install_check = function () {
      var mc = getM();
      var blockers = [];
      var warnings = ['安装会接管面板标准路径 /www/server/mysql 与 /etc/my.cnf，面板原生「数据库」功能将直接可用'];
      if (mc.versions.length) blockers.push('已存在 MySQL 实例 ' + mc.versions[0].v + '（本插件只管理一个实例，请先在实例页卸载）');
      return {
        ok: blockers.length === 0, blockers: blockers, warnings: warnings,
        series: '8.4', patch: '8.4.13', method: 'binary', single_instance: true,
        plan: {
          port: 3306, datadir: '/www/server/data', basedir: '/www/server/mysql',
          socket: '/tmp/mysql.sock', cnf: '/etc/my.cnf',
          memory: { total: 67055898624, available: 57902989312 },
          disk_free: 864082800640, need_bytes: 1835056300, deps_ok: true,
          url: 'https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.13-linux-glibc2.28-x86_64.tar.xz',
          download_size: 834116500, md5: 'a9df9b2879009eb0bfdb9ece3315a3b1'
        },
        glibc: '2.41'
      };
    };
    H.install_start = function (p) {
      if (getM().versions.length) throw new Error('已存在 MySQL 实例，请先卸载后再安装');
      var job = startJob('install', '8.4.13', {
        title: '安装 MySQL 8.4.13（面板标准路径）',
        patch: '8.4.13',
        meta: {
          method: 'binary', port: 3306, datadir: '/www/server/data',
          basedir: '/www/server/mysql', root_password: p.root_password || ''
        }
      });
      return { job_id: job.job_id };
    };
    H.build_start = function (p) {
      var job = startJob('build', p.patch || p.series, {
        title: '源码构建 MySQL ' + p.patch,
        patch: p.patch,
        meta: { method: 'source', port: Number(p.port) || 3309, opt_profile: p.opt_profile, extra_cmake: p.extra_cmake }
      });
      return { job_id: job.job_id };
    };
    H.deps_probe = function () {
      var required = [
        { pkg: 'cmake', state: 'ok' }, { pkg: 'gcc', state: 'ok' }, { pkg: 'g++', state: 'ok' },
        { pkg: 'bison', state: 'ok' }, { pkg: 'libssl-dev', state: 'ok' }, { pkg: 'libncurses-dev', state: 'ok' },
        { pkg: 'libaio-dev', state: 'ok' }, { pkg: 'pkg-config', state: 'ok' }
      ];
      var missing = required.filter(function (r) { return r.state !== 'ok'; }).map(function (r) { return r.pkg; });
      return {
        platform: { id: 'debian', ver: '12', family: 'debian' },
        required: required, missing: missing, plan: missing.length ? [{ cmd: 'apt-get install -y ' + missing.join(' '), packages: missing }] : [],
        toolchain: { cmake: '3.31.4', gcc: '12.2.0', gxx: '12.2.0', bison: '3.8.2' }
      };
    };
    H.uninstall_check = function (p) {
      var ver = verOf(p);
      var v = versionOf(ver);
      if (!v) throw new Error('实例不存在：' + (ver || '（未安装）'));
      var blockers = [];
      var warnings = [];
      if (v.running || v.status === 'running') blockers.push('MySQL ' + ver + ' 正在运行，请先在「服务」页停止服务');
      warnings.push('卸载会移除 /www/server/mysql、/etc/my.cnf、/etc/init.d/mysqld 与 version.pl，面板原生「数据库」功能将暂时不可用');
      warnings.push('数据目录 /www/server/data 默认保留（可在确认时勾选一并删除）');
      return {
        ok: blockers.length === 0, blockers: blockers, warnings: warnings,
        artifacts: [
          { path: '/www/server/mysql（安装目录）', size: v.size },
          { path: '/etc/my.cnf（面板标准配置）', size: 1842 },
          { path: '/etc/init.d/mysqld（启动脚本）', size: 1024 },
          { path: '/www/server/mysql/version.pl（面板标记）', size: 16 }
        ],
        protect: [
          { name: '数据目录 /www/server/data', size: 1241513984 },
          { name: '面板 config.mysql_root 凭据', size: 256 }
        ]
      };
    };
    H.uninstall_version = function (p) {
      var mc = getM();
      var ver = verOf(p);
      var v = versionOf(ver);
      if (!v) throw new Error('实例不存在：' + (ver || '（未安装）'));
      if (v.running || v.status === 'running') throw new Error('服务正在运行，无法卸载');
      if (!(String(p.confirm || '') === '1' || String(p.confirm || '') === String(ver))) throw new Error('确认文本不匹配，未执行卸载');
      mc.versions = [];
      mc.panel.recognized = false;
      mc.panel.instance = '';
      mc.panel.version_pl = '';
      mc.panel.panel_mysql_root_set = false;
      mc.panel.checks = (mc.panel.checks || []).map(function (c) {
        return { id: c.id, title: c.title, level: 'warn', detail: '实例已卸载，等待重新安装', fix: c.fix || '' };
      });
      return {
        removed: ['/www/server/mysql', '/etc/my.cnf', '/etc/init.d/mysqld', '/www/server/mysql/version.pl'],
        kept: p.drop_data ? [] : ['/www/server/data']
      };
    };

    H.job_list = function (p) {
      var list = jobsSorted().filter(function (j) {
        if (p.ver && j.ver !== p.ver) return false;
        if (p.kind && j.kind !== p.kind) return false;
        if (p.status && j.status !== p.status) return false;
        return true;
      });
      return { jobs: clone(list) };
    };
    H.job_state = function (p) {
      var job = jobBy(p.job_id);
      if (!job) throw new Error('任务不存在：' + p.job_id);
      seedLogs(job);
      tickJob(job);
      return { job_id: job.job_id, state: stateOf(job), log_lines: (job.logs || []).length, tail: (job.logs || []).slice(-120) };
    };
    H.job_log = function (p) {
      var job = jobBy(p.job_id);
      if (!job) throw new Error('任务不存在：' + p.job_id);
      seedLogs(job);
      var offset = Math.max(0, Number(p.offset) || 0);
      var lines = job.logs.slice(offset);
      return { next: offset + lines.length, lines: lines, state: stateOf(job) };
    };
    H.job_cancel = function (p) {
      var job = jobBy(p.job_id);
      if (!job) throw new Error('任务不存在：' + p.job_id);
      if (job.status === 'running') {
        job.status = 'cancelled';
        job.error = '用户取消';
        job.ended_at = now();
        pushLog(job, '[cancelled] 任务已取消');
      }
      return { cancelled: true };
    };
    // ---- 服务 ----
    H.service_status = function (p) {
      var v = getM().service[p.ver];
      if (!v) throw new Error('版本不存在：' + p.ver);
      var c = clone(v);
      c.uptime = c.running ? Math.max(0, now() - (Math.floor(Date.now() / 1000) - c.uptime)) : 0;
      return c;
    };
    H.service_action = function (p) {
      var svc = getM().service[p.ver];
      if (!svc) throw new Error('版本不存在：' + p.ver);
      var action = p.action;
      if (action === 'start' || action === 'restart') {
        svc.running = true;
        svc.pid = 21044 + Number(p.ver.replace(/\./g, '').slice(-2) || 0);
        svc.connections = Math.max(1, svc.connections || 1);
        svc.socket_ready = true;
        if (action === 'restart') svc.uptime = 1;
      } else if (action === 'stop') {
        svc.running = false;
        svc.pid = 0;
        svc.connections = 0;
        svc.uptime = 0;
        svc.socket_ready = false;
      } else if (action === 'reload') {
        svc.pid = svc.running ? svc.pid || 21044 : 0;
      }
      var vv = versionOf(p.ver);
      if (vv) {
        vv.status = svc.running ? 'running' : 'stopped';
        vv.started_at = svc.running ? now() - 1 : 0;
        vv.socket_ready = svc.socket_ready;
      }
      return { v: p.ver, running: svc.running, output: 'mysqld ' + action + '：done' };
    };
    H.processlist = function (p) {
      var svc = getM().service[p.ver];
      if (!svc || !svc.running) return { processes: [], count: 0 };
      var list = getM().processes[p.ver] || [];
      return { processes: clone(list), count: list.length };
    };
    H.kill_process = function (p) {
      var list = getM().processes[p.ver] || [];
      var id = Number(p.id);
      var found = null;
      list.forEach(function (item) { if (item.id === id) found = item; });
      if (!found) throw new Error('进程不存在或已结束：' + p.id);
      getM().processes[p.ver] = list.filter(function (item) { return item.id !== id; });
      return { id: id, killed: true };
    };
    function logEntry(ver, kind) {
      var pack = getM().logs[ver];
      if (!pack) throw new Error('版本不存在：' + ver);
      var files = pack.files.filter(function (f) { return f.kind === kind; });
      var lines = (pack.tails[kind] || []).slice();
      return { pack: pack, files: files, lines: lines };
    }
    H.logs_files = function (p) {
      var ver = verOf(p);
      var pack = getM().logs[ver];
      if (!pack) throw new Error('版本不存在：' + ver);
      return { files: clone(pack.files), dir: pack.dir, binlogs: clone(pack.binlogs || []) };
    };
    H.logs_tail = function (p) {
      var entry = logEntry(p.ver, p.kind || 'error');
      var lines = entry.lines;
      var want = Number(p.lines) || 200;
      var truncated = lines.length > want;
      if (truncated) lines = lines.slice(-want);
      var file = entry.files[0] || { path: entry.pack.dir + '/' + (p.kind || 'error') + '.log' };
      return { path: file.path, lines: lines, truncated: truncated };
    };
    H.logs_errors = function (p) {
      var entry = logEntry(p.ver, 'error');
      return { error_log: entry.lines.slice(-40), slow_log: (getM().logs[p.ver].tails.slow || []).slice(-20), count: entry.lines.length };
    };

    // ---- 数据库 ----
    H.db_list = function (p) {
      var list = getM().dbs[p.ver];
      if (!list) throw new Error('版本不存在：' + p.ver);
      var sorted = clone(list).sort(function (a, b) { return b.size - a.size; });
      var total = sorted.reduce(function (sum, db) { return sum + db.size; }, 0);
      var tables = sorted.reduce(function (sum, db) { return sum + db.tables; }, 0);
      return { databases: sorted, total_size: total, tables: tables };
    };
    H.db_charsets = function () {
      return {
        charsets: [
          { name: 'utf8mb4', default_collation: 'utf8mb4_0900_ai_ci', maxlen: 4 },
          { name: 'utf8mb3', default_collation: 'utf8mb3_general_ci', maxlen: 3 },
          { name: 'latin1', default_collation: 'latin1_swedish_ci', maxlen: 1 },
          { name: 'gbk', default_collation: 'gbk_chinese_ci', maxlen: 2 },
          { name: 'gb18030', default_collation: 'gb18030_chinese_ci', maxlen: 4 },
          { name: 'ascii', default_collation: 'ascii_general_ci', maxlen: 1 },
          { name: 'binary', default_collation: 'binary', maxlen: 1 },
          { name: 'utf16', default_collation: 'utf16_general_ci', maxlen: 4 }
        ],
        collations: [
          { name: 'utf8mb4_0900_ai_ci', charset: 'utf8mb4', is_default: true },
          { name: 'utf8mb4_0900_as_cs', charset: 'utf8mb4', is_default: false },
          { name: 'utf8mb4_general_ci', charset: 'utf8mb4', is_default: false },
          { name: 'utf8mb4_unicode_ci', charset: 'utf8mb4', is_default: false },
          { name: 'utf8mb4_bin', charset: 'utf8mb4', is_default: false },
          { name: 'utf8mb3_general_ci', charset: 'utf8mb3', is_default: true },
          { name: 'utf8mb3_bin', charset: 'utf8mb3', is_default: false },
          { name: 'latin1_swedish_ci', charset: 'latin1', is_default: true },
          { name: 'gbk_chinese_ci', charset: 'gbk', is_default: true },
          { name: 'gb18030_chinese_ci', charset: 'gb18030', is_default: true },
          { name: 'ascii_general_ci', charset: 'ascii', is_default: true },
          { name: 'binary', charset: 'binary', is_default: true }
        ]
      };
    };
    H.db_create = function (p) {
      var mc = getM();
      var list = mc.dbs[p.ver];
      if (!list) throw new Error('版本不存在：' + p.ver);
      var name = String(p.name || '').trim();
      if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) throw new Error('库名只能包含字母、数字和下划线，长度 1~64');
      if (list.some(function (db) { return db.name === name; })) throw new Error('数据库已存在：' + name);
      var charset = p.charset || 'utf8mb4';
      var collation = p.collation || (charset === 'utf8mb4' ? 'utf8mb4_0900_ai_ci' : charset + '_general_ci');
      list.push({
        name: name, charset: charset, collation: collation, tables: 0, rows: 0, size: 0, data_size: 0, index_size: 0,
        engine: 'InnoDB', system: false, last_updated: now()
      });
      return { name: name, charset: charset, collation: collation };
    };
    H.db_drop = function (p) {
      var mc = getM();
      var list = mc.dbs[p.ver];
      if (!list) throw new Error('版本不存在：' + p.ver);
      var found = null;
      list.forEach(function (db) { if (db.name === p.db || db.name === p.name) found = db; });
      if (!found) throw new Error('数据库不存在：' + (p.db || p.name));
      if (found.system) throw new Error('系统库不允许删除：' + found.name);
      if (String(p.confirm || '') !== found.name) throw new Error('确认文本与库名不一致，未执行删除');
      mc.dbs[p.ver] = list.filter(function (db) { return db.name !== found.name; });
      return { name: found.name };
    };
    H.db_detail = function (p) {
      var list = getM().dbs[p.ver] || [];
      var found = null;
      list.forEach(function (db) { if (db.name === p.db) found = db; });
      if (!found) throw new Error('数据库不存在：' + p.db);
      var tables = getM().detail[p.db];
      if (!tables) {
        tables = [];
        var names = ['users', 'orders', 'items', 'payments', 'products', 'sessions', 'logs', 'settings', 'categories', 'tags', 'reviews', 'shipments'];
        var count = Math.min(12, found.tables || 0);
        for (var i = 0; i < count; i++) {
          var rows = Math.max(0, Math.round((found.rows || 0) / Math.max(1, count) * (0.4 + (i % 5) * 0.2)));
          tables.push({
            name: names[i], engine: 'InnoDB', rows: rows,
            size: Math.round((found.size || 0) / Math.max(1, count) * (0.5 + (i % 4) * 0.25)),
            data_size: Math.round((found.size || 0) / Math.max(1, count) * 0.4),
            index_size: Math.round((found.size || 0) / Math.max(1, count) * 0.15),
            created: now() - 22 * 86400, updated: now() - i * 3600,
            collation: found.collation, comment: i === 0 ? '主表' : ''
          });
        }
      }
      var engines = {};
      tables.forEach(function (t) { engines[t.engine] = (engines[t.engine] || 0) + 1; });
      return { db: found.name, charset: found.charset, collation: found.collation, tables: clone(tables), total_size: found.size, engines: engines };
    };
    H.tables_list = function (p) {
      var detail = H.db_detail({ ver: p.ver, db: p.db });
      var list = detail.tables;
      if (p.q) {
        var q = String(p.q).toLowerCase();
        list = list.filter(function (t) { return t.name.toLowerCase().indexOf(q) >= 0; });
      }
      var page = Math.max(1, Number(p.page) || 1);
      var limit = Math.max(1, Number(p.limit) || 50);
      return { tables: list.slice((page - 1) * limit, page * limit), total: list.length, page: page, page_size: limit };
    };
    H.table_action = function (p) {
      var detail = H.db_detail({ ver: p.ver, db: p.db });
      var table = null;
      detail.tables.forEach(function (t) { if (t.name === p.table) table = t; });
      if (!table) throw new Error('表不存在：' + p.table);
      if (p.action === 'truncate') table.rows = 0;
      var cost = (0.12 + Math.random() * 0.4).toFixed(2);
      var output = 'Table ' + p.db + '.' + p.table + ' ' + p.action + ' 完成，耗时 ' + cost + 's';
      if (p.action === 'check') output += '，状态：OK';
      return { action: p.action, table: p.table, output: output };
    };
    H.sql_query = function (p) {
      var mc = getM();
      var sql = String(p.sql || '').trim();
      if (!sql) throw new Error('SQL 不能为空');
      if (!/^(SELECT|SHOW|EXPLAIN|DESC|DESCRIBE|WITH)\b/i.test(sql)) throw new Error('只允许执行只读语句（SELECT / SHOW / EXPLAIN / DESC / WITH）');
      if (/\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|SET|USE|CALL|LOAD|LOCK)\b/i.test(sql)) {
        throw new Error('检测到写操作关键字，查询台只允许只读语句');
      }
      var cols = [];
      var rows = [];
      var upper = sql.toUpperCase();
      if (upper.indexOf('SHOW DATABASES') === 0) {
        cols = ['Database'];
        rows = (mc.dbs[p.ver] || []).map(function (db) { return [db.name]; });
      } else if (upper.indexOf('SHOW TABLES') === 0) {
        cols = ['Tables_in_' + (p.db || 'app_prod')];
        rows = (mc.detail[p.db] || mc.detail.app_prod).map(function (t) { return [t.name]; });
      } else if (upper.indexOf('SHOW VARIABLES') === 0) {
        cols = ['Variable_name', 'Value'];
        Object.keys(mc.runtime.vars).slice(0, 20).forEach(function (k) { rows.push([k, mc.runtime.vars[k]]); });
      } else if (upper.indexOf('SHOW PROCESSLIST') === 0) {
        cols = ['Id', 'User', 'Host', 'db', 'Command', 'Time', 'State', 'Info'];
        (mc.processes[p.ver] || []).forEach(function (pr) { rows.push([pr.id, pr.user, pr.host, pr.db || '', pr.command, pr.time, pr.state, pr.info || '']); });
      } else if (upper.indexOf('EXPLAIN') === 0) {
        cols = ['id', 'select_type', 'table', 'partitions', 'type', 'possible_keys', 'key', 'key_len', 'ref', 'rows', 'filtered', 'Extra'];
        rows = [[1, 'SIMPLE', 'orders', 'NULL', 'ref', 'idx_user_status', 'idx_user_status', '8', 'const', 1840, 10.0, 'Using index condition; Using where']];
      } else if (/VERSION\(\)/i.test(sql)) {
        cols = ['VERSION()'];
        rows = [['8.4.13']];
      } else if (/COUNT\(\*\)/i.test(sql)) {
        cols = ['COUNT(*)'];
        rows = [[8420331]];
      } else if (/FROM\s+`?\w+`?\.`?audit_log`?/i.test(sql)) {
        cols = ['id', 'action', 'user', 'created_at'];
        for (var i = 0; i < 500; i++) rows.push([100000 + i, 'login', 'app_rw', '2026-12-14 12:' + (10 + (i % 50)) + ':00']);
      } else {
        cols = ['id', 'email', 'status', 'created_at'];
        for (var j = 0; j < 12; j++) rows.push([1000 + j, 'user' + (1000 + j) + '@example.com', j % 4 === 0 ? 'inactive' : 'active', '2026-12-' + (10 + (j % 4)) + ' 09:2' + (j % 9) + ':14']);
      }
      var limit = Math.max(1, Number(p.limit) || 200);
      var truncated = rows.length > limit;
      if (truncated) rows = rows.slice(0, limit);
      return {
        columns: cols, rows: rows, row_count: rows.length,
        elapsed_ms: Math.round((2.4 + Math.random() * 6) * 10) / 10,
        truncated: truncated, statement: sql
      };
    };

    // ---- 用户与权限 ----
    H.user_list = function (p) {
      var list = getM().users[p.ver];
      if (!list) throw new Error('版本不存在：' + p.ver);
      return { users: clone(list), count: list.length };
    };
    H.user_create = function (p) {
      var mc = getM();
      var list = mc.users[p.ver];
      if (!list) throw new Error('版本不存在：' + p.ver);
      if (!p.user) throw new Error('用户名不能为空');
      if (!p.password || String(p.password).length < 8) throw new Error('密码至少 8 位');
      var host = p.host || 'localhost';
      if (list.some(function (u) { return u.user === p.user && u.host === host; })) throw new Error('用户已存在：' + p.user + '@' + host);
      var user = {
        user: p.user, host: host, plugin: p.auth_plugin || 'caching_sha2_password',
        locked: false, expired: false, has_password: true, ssl_type: '', is_root: false,
        db_count: 0, global_privs: [], last_seen: 0
      };
      list.push(user);
      var grants = [];
      try { grants = typeof p.grants === 'string' ? JSON.parse(p.grants) : (p.grants || []); } catch (e) { grants = []; }
      if (Array.isArray(grants) && grants.length) {
        mc.grants[p.user + '@' + host] = {
          global: [],
          databases: grants.map(function (g) { return { db: g.db, privs: g.privs || [] }; }),
          tables: [], resource_limits: {}
        };
        user.db_count = grants.length;
      }
      return { user: user.user, host: user.host };
    };
    H.user_drop = function (p) {
      var mc = getM();
      var list = mc.users[p.ver] || [];
      var found = null;
      list.forEach(function (u) { if (u.user === p.user && u.host === p.host) found = u; });
      if (!found) throw new Error('用户不存在：' + p.user + '@' + p.host);
      if (found.is_root) throw new Error('root 用户不允许通过插件删除');
      var expect = p.user + '@' + p.host;
      if (String(p.confirm || '') !== expect) throw new Error('确认文本不匹配，未执行删除');
      mc.users[p.ver] = list.filter(function (u) { return !(u.user === p.user && u.host === p.host); });
      delete mc.grants[expect];
      return { user: p.user, host: p.host };
    };
    H.user_password = function (p) {
      var list = getM().users[p.ver] || [];
      var found = null;
      list.forEach(function (u) { if (u.user === p.user && u.host === p.host) found = u; });
      if (!found) throw new Error('用户不存在：' + p.user + '@' + p.host);
      if (!p.password || String(p.password).length < 8) throw new Error('密码至少 8 位');
      found.has_password = true;
      return { user: p.user, host: p.host, changed: true };
    };
    H.user_grants = function (p) {
      var mc = getM();
      var key = p.user + '@' + p.host;
      if (mc.grants[key]) return clone(mc.grants[key]);
      var list = mc.users[p.ver] || [];
      var found = null;
      list.forEach(function (u) { if (u.user === p.user && u.host === p.host) found = u; });
      if (!found) throw new Error('用户不存在：' + key);
      return { global: (found.global_privs || []).slice(), databases: [], tables: [], resource_limits: {} };
    };
    function grantKey(p) { return p.user + '@' + p.host; }
    H.user_grant = function (p) {
      var mc = getM();
      var key = grantKey(p);
      var entry = mc.grants[key] || { global: [], databases: [], tables: [], resource_limits: {} };
      var privs = [];
      try { privs = typeof p.privs === 'string' ? JSON.parse(p.privs) : (p.privs || []); } catch (e) { privs = []; }
      if (!privs.length) throw new Error('请至少选择一项权限');
      var dbName = p.db || '*';
      if (dbName === '*' || dbName === '*.*') {
        privs.forEach(function (v) { if (entry.global.indexOf(v) < 0) entry.global.push(v); });
      } else {
        var row = null;
        entry.databases.forEach(function (d) { if (d.db === dbName) row = d; });
        if (!row) { row = { db: dbName, privs: [] }; entry.databases.push(row); }
        privs.forEach(function (v) { if (row.privs.indexOf(v) < 0) row.privs.push(v); });
      }
      mc.grants[key] = entry;
      return { user: p.user, host: p.host, db: dbName, privs: privs };
    };
    H.user_revoke = function (p) {
      var mc = getM();
      var key = grantKey(p);
      var entry = mc.grants[key];
      if (!entry) throw new Error('该用户没有可回收的权限记录');
      var privs = [];
      try { privs = typeof p.privs === 'string' ? JSON.parse(p.privs) : (p.privs || []); } catch (e) { privs = []; }
      var dbName = p.db || '*';
      if (dbName === '*' || dbName === '*.*') {
        entry.global = entry.global.filter(function (v) { return privs.indexOf(v) < 0; });
      } else {
        entry.databases.forEach(function (d) {
          if (d.db === dbName) d.privs = d.privs.filter(function (v) { return privs.indexOf(v) < 0; });
        });
        entry.databases = entry.databases.filter(function (d) { return d.privs.length > 0; });
      }
      return { user: p.user, host: p.host, db: dbName, privs: privs };
    };
    H.user_lock = function (p) {
      var list = getM().users[p.ver] || [];
      var found = null;
      list.forEach(function (u) { if (u.user === p.user && u.host === p.host) found = u; });
      if (!found) throw new Error('用户不存在：' + p.user + '@' + p.host);
      if (found.is_root && String(p.locked) === '1') throw new Error('root 用户不允许锁定');
      found.locked = String(p.locked) === '1';
      return { user: p.user, host: p.host, locked: found.locked };
    };
    H.privileges_catalog = function () { return clone(getM().privileges); };

    // ---- 备份 ----
    H.backup_list = function (p) {
      var mc = getM();
      var list = clone(mc.backups[p.ver] || []);
      var total = list.reduce(function (sum, b) { return sum + (b.size || 0); }, 0);
      return { backups: list, total_size: total, dir: '/www/server/sql_manager/backups/' + p.ver };
    };
    H.backup_policy = function () { return clone(getM().policy); };
    H.backup_start = function (p) {
      var job = startJob('backup', p.ver, {
        title: '备份 ' + (p.databases && p.databases !== 'all' ? '指定数据库' : '所有数据库') + '（' + (p.type === 'physical' ? '物理' : '逻辑') + '备份）',
        meta: { type: p.type, note: p.note, databases: p.databases, target_db: '' }
      });
      return { job_id: job.job_id };
    };
    H.backup_restore = function (p) {
      var job = startJob('restore', p.ver, {
        title: '恢复备份 ' + p.file,
        meta: { file: p.file, target_db: p.target_db }
      });
      return { job_id: job.job_id };
    };
    H.backup_delete = function (p) {
      var mc = getM();
      var list = mc.backups[p.ver] || [];
      var found = null;
      list.forEach(function (b) { if (b.file === p.file) found = b; });
      if (!found) throw new Error('备份不存在：' + p.file);
      mc.backups[p.ver] = list.filter(function (b) { return b.file !== p.file; });
      return { file: p.file };
    };
    H.backup_verify = function (p) {
      var list = getM().backups[p.ver] || [];
      var found = null;
      list.forEach(function (b) { if (b.file === p.file) found = b; });
      if (!found) throw new Error('备份不存在：' + p.file);
      found.verified = true;
      return { ok: true, size: found.size, tables: found.databases === 'all' ? 326 : 42, sha256: found.sha256, elapsed_ms: 1284, error: '' };
    };
    H.backup_schedule = function (p) {
      var mc = getM();
      if (!mc.schedules[p.ver]) mc.schedules[p.ver] = { enabled: false, cron: '30 3 * * *', keep: 7, type: 'logical', databases: 'all', last_run: 0, next_run: 0 };
      var schedule = mc.schedules[p.ver];
      var isWrite = p.enabled !== undefined || p.cron !== undefined || p.keep !== undefined;
      if (isWrite) {
        schedule.enabled = String(p.enabled) === '1' || String(p.enabled) === 'true';
        if (p.cron !== undefined) schedule.cron = p.cron;
        if (p.keep !== undefined) schedule.keep = Number(p.keep) || 7;
        if (p.type !== undefined) schedule.type = p.type;
        if (p.databases !== undefined) schedule.databases = p.databases;
      }
      var valid = String(schedule.cron).trim().split(/\s+/).length === 5;
      return {
        schedule: clone(schedule), cron_valid: valid,
        error: valid ? '' : 'cron 表达式格式错误：需要 5 个字段（分 时 日 月 周）'
      };
    };
    // ---- 配置 ----
    function cnfOf(ver) {
      return getM().cnf[ver] || null;
    }
    H.cnf_get = function (p) {
      var cnf = cnfOf(p.ver);
      if (!cnf) return { path: '/www/server/mysql/' + p.ver + '/etc/my.cnf', exists: false, sections: {}, order: [], includes: [], effective: {}, mtime: 0, size: 0 };
      return clone(cnf);
    };
    H.cnf_kb = function (p) {
      var vars = getM().kb.vars;
      var out = {};
      var q = String(p.q || '').toLowerCase();
      Object.keys(vars).forEach(function (k) {
        if (!q || k.toLowerCase().indexOf(q) >= 0 || String(vars[k].title).indexOf(q) >= 0) out[k] = clone(vars[k]);
      });
      return { vars: out };
    };
    H.cnf_profiles = function () { return { profiles: clone(getM().profiles) }; };
    function addSnapshot(mc, ver, note) {
      var stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      var snap = { id: stamp, file: '/www/server/sql_manager/snapshots/' + ver + '/my.cnf.' + stamp, created_at: now(), note: note || '保存前自动快照', size: 1842 };
      mc.snapshots[ver] = mc.snapshots[ver] || [];
      mc.snapshots[ver].unshift(snap);
      return snap;
    }
    H.cnf_apply_profile = function (p) {
      var mc = getM();
      var cnf = cnfOf(p.ver);
      if (!cnf) throw new Error('未找到 my.cnf，无法应用预设');
      var profile = null;
      mc.profiles.forEach(function (x) { if (x.id === p.profile) profile = x; });
      if (!profile) throw new Error('预设不存在：' + p.profile);
      var list = cnf.sections['[mysqld]'] || [];
      var applied = [];
      Object.keys(profile.items).forEach(function (key) {
        var value = profile.items[key];
        var row = null;
        list.forEach(function (x) { if (x.key === key) row = x; });
        if (row) row.value = String(value);
        else { list.push({ key: key, value: String(value), line: 0, comment: '' }); }
        applied.push(key);
      });
      cnf.sections['[mysqld]'] = list;
      var snap = addSnapshot(mc, p.ver, '应用预设：' + profile.title);
      return { applied: applied, snapshot: snap };
    };
    H.cnf_diagnose = function (p) {
      var diag = clone(getM().diagnose);
      diag.ver = p.ver;
      return diag;
    };
    H.cnf_snapshots = function (p) {
      return { snapshots: clone(getM().snapshots[p.ver] || []) };
    };
    H.cnf_restore = function (p) {
      var mc = getM();
      var list = mc.snapshots[p.ver] || [];
      var found = null;
      list.forEach(function (s) { if (s.id === p.id) found = s; });
      if (!found) throw new Error('快照不存在：' + p.id);
      return { restored: true, snapshot: clone(found) };
    };
    H.cnf_save = function (p) {
      var mc = getM();
      var cnf = cnfOf(p.ver);
      if (!cnf) throw new Error('未找到 my.cnf');
      var changes = p.changes;
      if (typeof changes === 'string') { try { changes = JSON.parse(changes); } catch (e) { changes = []; } }
      if (!Array.isArray(changes) || !changes.length) throw new Error('没有需要保存的变更');
      var applied = [];
      var restart = [];
      var reload = [];
      changes.forEach(function (ch) {
        var section = ch.section || '[mysqld]';
        var list = cnf.sections[section];
        if (!list) { list = []; cnf.sections[section] = list; cnf.order.push(section); }
        var row = null;
        list.forEach(function (x) { if (x.key === ch.key) row = x; });
        if (ch.remove) {
          if (row) {
            cnf.sections[section] = list.filter(function (x) { return x.key !== ch.key; });
            delete cnf.effective[ch.key];
            applied.push({ section: section, key: ch.key, remove: true });
          }
          return;
        }
        if (row) {
          row.value = String(ch.value);
          applied.push({ section: section, key: ch.key, value: String(ch.value) });
        } else {
          cnf.sections[section].push({ key: ch.key, value: String(ch.value), line: 0, comment: '' });
          applied.push({ section: section, key: ch.key, value: String(ch.value), added: true });
        }
        cnf.effective[ch.key] = String(ch.value);
        if (/^(innodb_buffer_pool_size|innodb_buffer_pool_instances|max_connections|table_open_cache|tmp_table_size|max_heap_table_size|thread_cache_size|sort_buffer_size|join_buffer_size|innodb_redo_log_capacity|innodb_flush_method|innodb_io_capacity|skip_name_resolve)$/.test(ch.key)) restart.push(ch.key);
        else reload.push(ch.key);
      });
      cnf.mtime = now();
      var snap = addSnapshot(mc, p.ver, p.note || '配置保存');
      return { path: cnf.path, applied: applied, snapshot: snap, restart_required: restart, reload_required: reload };
    };
    H.runtime_vars = function (p) {
      var vars = getM().runtime.vars;
      var q = String(p.q || '').toLowerCase();
      var out = {};
      var limit = Math.max(1, Number(p.limit) || 100);
      Object.keys(vars).forEach(function (k) {
        if (q && k.toLowerCase().indexOf(q) < 0 && String(vars[k]).toLowerCase().indexOf(q) < 0) return;
        if (Object.keys(out).length < limit) out[k] = String(vars[k]);
      });
      return { vars: out, count: Object.keys(out).length };
    };
    H.runtime_set = function (p) {
      if (!p.key) throw new Error('变量名不能为空');
      if (!/^[A-Za-z0-9_.]+$/.test(p.key)) throw new Error('变量名格式不正确');
      return getM().runtimeSet(p.key, p.value);
    };

    // ---- 监控 ----
    H.monitor_status = function () { return clone(getM().monitorStatus); };
    H.monitor_toggle = function (p) {
      var mc = getM();
      mc.monitorStatus.enabled = String(p.enabled) === '1' || String(p.enabled) === 'true';
      return { enabled: mc.monitorStatus.enabled };
    };
    H.monitor_snapshot = function (p) {
      var range = p.range || '1h';
      var points = Mock.makeSeries(range);
      var latest = points[points.length - 1] ? clone(points[points.length - 1]) : {};
      var sumQps = 0;
      var maxQps = 0;
      var maxConns = 0;
      var slowTotal = 0;
      points.forEach(function (pt) {
        sumQps += pt.qps;
        if (pt.qps > maxQps) maxQps = pt.qps;
        if (pt.conns > maxConns) maxConns = pt.conns;
        slowTotal += pt.slow;
      });
      latest.free_bytes = 128849018880;
      return {
        range: range, points: points, latest: latest,
        sources: {
          observer: { running: true, last_sample: now() - 2, points: points.length, interval: 5 },
          server: { connected: true, full_version: '8.4.13', uptime: 3 * 86400 },
          uptime: 3 * 86400
        },
        summary: {
          qps_avg: Math.round(sumQps / points.length * 10) / 10,
          qps_max: maxQps, conns_max: maxConns, slow_total: slowTotal
        }
      };
    };
    H.monitor_diagnose = function () { return clone(getM().monitorDiagnose); };
    H.monitor_replication = function (p) {
      if (p.ver !== '8.4.13') return { configured: false, replicas: [], master: null };
      return clone(getM().replication);
    };
    H.monitor_innodb = function () { return clone(getM().innodb); };
    H.monitor_slowlog = function (p) {
      var lines = getM().slowTool.lines.slice();
      var want = Number(p.lines) || 20;
      if (lines.length > want) lines = lines.slice(-want);
      return { lines: lines, path: getM().slowTool.path };
    };

    // 演示模式下的方法分发：所有接口至少 40ms 延迟，让骨架屏可见
    function api(method, params) {
      return new Promise(function (resolve, reject) {
        setTimeout(function () {
          try {
            var handler = H[method];
            if (!handler) { resolve({}); return; }
            resolve(handler(params || {}));
          } catch (error) {
            reject(new Error(error && error.message ? error.message : String(error)));
          }
        }, 40);
      });
    }

    return { api: api, methods: H };
  })();
  // ---------------------------------------------------------------- UI 组件
  var UI = (function () {
    var ICONS = {
      database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
      plus: 'M12 5v14M5 12h14',
      refresh: 'M20 11a8 8 0 1 0-2.3 6M20 5v6h-6',
      play: 'M7 4l13 8-13 8V4Z',
      stop: 'M6 6h12v12H6z',
      power: 'M12 3v9M6.4 6.4a8 8 0 1 0 11.2 0',
      trash: 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13',
      key: 'M14 10a4 4 0 1 0-7.5 2L3 15.5V19h3.5l1-1v-2h2l1.5-1.5A4 4 0 0 0 14 10Z',
      user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0',
      backup: 'M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3v10c0 1.7-3.6 3-8 3s-8-1.3-8-3V7Zm0 5c0 1.7 3.6 3 8 3s8-1.3 8-3',
      chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
      file: 'M6 3h8l4 4v14H6V3Zm8 0v5h5',
      settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8-3a8 8 0 0 0-.2-1.8l2-1.6-2-3.4-2.4 1a8 8 0 0 0-3-1.8L14 2h-4l-.4 2.4a8 8 0 0 0-3 1.8l-2.4-1-2 3.4 2 1.6A8 8 0 0 0 4 12c0 .6.1 1.2.2 1.8l-2 1.6 2 3.4 2.4-1a8 8 0 0 0 3 1.8L10 22h4l.4-2.4a8 8 0 0 0 3-1.8l2.4 1 2-3.4-2-1.6c.1-.6.2-1.2.2-1.8Z',
      lock: 'M6 11h12v10H6V11Zm3 0V7a3 3 0 0 1 6 0v4',
      unlock: 'M6 11h12v10H6V11Zm3 0V7a3 3 0 0 1 5.5-1.6',
      search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm10 2-4.5-4.5',
      chevron: 'M9 6l6 6-6 6',
      info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-14h.01M11 12h1v5h1',
      warning: 'M12 3 2 21h20L12 3Zm0 6v6m0 3h.01',
      check: 'M20 6 9 17l-5-5',
      x: 'M18 6 6 18M6 6l12 12',
      clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-15v6l4 2',
      download: 'M12 3v13m0 0 5-5m-5 5-5-5M4 21h16',
      terminal: 'M4 5h16v14H4V5Zm4 4 3 3-3 3m6 0h4',
      shield: 'M12 3 5 6v6c0 5 3 8 7 9 4-1 7-4 7-9V6l-7-3Zm-3 9 2 2 4-4',
      arrowRight: 'M5 12h14m0 0-6-6m6 6-6 6',
      arrowLeft: 'M19 12H5m0 0 6-6m-6 6 6 6',
      chevronDown: 'M6 9l6 6 6-6',
      plug: 'M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4',
      wrench: 'M14.7 6.3a4 4 0 0 0-5 5L3 18l3 3 6.7-6.7a4 4 0 0 0 5-5l-2.3 2.3-2-2 2.3-2.3Z',
      copy: 'M9 9h11v11H9V9ZM5 15V4h11',
      server: 'M4 4h16v6H4V4Zm0 10h16v6H4v-6Zm4-7h.01M8 17h.01',
      folder: 'M3 6h6l2 2h10v11H3V6Z',
      link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 1 0-5.7-5.7l-1.5 1.5M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 1 0 5.7 5.7l1.5-1.5'
    };

    function icon(name, size) {
      var path = ICONS[name];
      if (!path) return '';
      var s = size || 14;
      return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;vertical-align:-2px">' +
        '<path d="' + path + '"/></svg>';
    }

    function toast(message, kind) {
      var wrap = $('#smToasts');
      if (!wrap) return;
      var node = document.createElement('div');
      node.className = 'sm-toast ' + (kind || '');
      node.textContent = message;
      wrap.appendChild(node);
      setTimeout(function () { node.remove(); }, kind === 'err' ? 5200 : 3200);
    }

    function modal(options) {
      options = options || {};
      var mask = document.createElement('div');
      mask.className = 'sm-mask';
      var size = options.wide ? ' wide' : (options.narrow ? ' narrow' : '');
      mask.innerHTML =
        '<div class="sm-modal' + size + '">' +
        '<div class="sm-modal-head">' + esc(options.title || '') +
        '<span class="sm-spacer"></span>' +
        '<button class="sm-btn xs ghost" data-close title="关闭">' + icon('x', 13) + '</button>' +
        '</div>' +
        '<div class="sm-modal-body' + (options.flush ? ' flush' : '') + '">' + (options.body || '') + '</div>' +
        (options.foot ? '<div class="sm-modal-foot">' + options.foot + '</div>' : '') +
        '</div>';
      rootEl().appendChild(mask);
      hydrate(mask);
      var settled = false;
      var api = {
        mask: mask,
        el: mask.querySelector('.sm-modal'),
        q: function (sel) { return mask.querySelector(sel); },
        close: function () {
          if (settled) return;
          settled = true;
          closeSelectMenu();
          mask.remove();
          if (options.onClose) options.onClose();
        },
        settle: function () { settled = true; }
      };
      mask.addEventListener('click', function (event) {
        if (event.target === mask || (event.target.closest && event.target.closest('[data-close]'))) api.close();
      });
      var escHandler = function (event) {
        if (event.key === 'Escape') { api.close(); document.removeEventListener('keydown', escHandler); }
      };
      document.addEventListener('keydown', escHandler);
      var focusable = mask.querySelector('input, select, textarea, button');
      if (focusable) setTimeout(function () { try { focusable.focus(); } catch (e) {} }, 60);
      return api;
    }

    // 统一二次确认；input 传入 {label, placeholder, expect, required} 时返回输入值
    function confirm(options) {
      options = options || {};
      return new Promise(function (resolve) {
        var html = '<div style="font-size:12.5px;line-height:1.65;color:var(--sm-text-2)">' + (options.html || '') + '</div>';
        if (options.note) html += '<div class="sm-warn-box" style="margin-top:10px">' + options.note + '</div>';
        if (options.input) {
          html += '<div class="sm-field" style="margin-top:12px"><label>' + esc(options.input.label || '确认') + (options.input.required ? '<span class="req">*</span>' : '') + '</label>' +
            '<input class="sm-input sm-mono" id="smConfirmInput" autocomplete="off" placeholder="' + esc(options.input.placeholder || '') + '"></div>';
        }
        var dialog = modal({
          title: options.title || '确认操作',
          narrow: true,
          body: html,
          foot: '<button class="sm-btn" data-close>取消</button>' +
            '<button class="sm-btn primary' + (options.danger ? ' danger' : '') + '" id="smConfirmOk">' + esc(options.okText || '确定') + '</button>',
          onClose: function () { if (!done) resolve(null); }
        });
        var done = false;
        var input = dialog.q('#smConfirmInput');
        var finish = function (value) {
          done = true;
          dialog.settle();
          dialog.mask.remove();
          resolve(value);
        };
        dialog.q('#smConfirmOk').addEventListener('click', function () {
          var value = input ? (input.value || '').trim() : true;
          if (options.input && options.input.required && !value) { toast('请输入确认内容', 'warn'); return; }
          if (options.input && options.input.expect && value !== options.input.expect) {
            toast('输入不匹配，请重新确认', 'err');
            input.focus();
            return;
          }
          finish(value);
        });
      });
    }

    function pill(text, kind) {
      return '<span class="sm-tag ' + (kind || '') + '">' + esc(text) + '</span>';
    }
    function badge(text, kind) {
      return '<span class="sm-badge ' + (kind || '') + '">' + text + '</span>';
    }
    function kv(key, value, mono) {
      return '<div class="sm-kv"><span class="sm-kv-k">' + esc(key) + '</span>' +
        '<span class="sm-kv-v' + (mono ? ' mono' : '') + '">' + value + '</span></div>';
    }
    function empty(options) {
      options = options || {};
      return '<div class="sm-empty">' +
        (options.icon ? '<div class="sm-empty-icon">' + options.icon + '</div>' : '') +
        '<div class="sm-empty-title">' + esc(options.title || '暂无数据') + '</div>' +
        (options.text ? '<div class="sm-empty-text">' + esc(options.text) + '</div>' : '') +
        (options.actions ? '<div class="sm-empty-actions">' + options.actions + '</div>' : '') +
        '</div>';
    }
    function errorBox(message, title) {
      return '<div class="sm-error-box"><div class="title">' + esc(title || '加载失败') + '</div>' + esc(message) + '</div>';
    }
    function progress(percent, cls) {
      var value = Math.max(0, Math.min(100, Number(percent) || 0));
      return '<div class="sm-progress-row"><div class="sm-progress ' + (cls || '') + '"><i style="width:' + value + '%"></i></div>' +
        '<span class="sm-progress-text">' + value + '%</span></div>';
    }
    function jobStatus(status) {
      var map = { running: ['进行中', 'warn'], done: ['成功', 'ok'], failed: ['失败', 'err'], cancelled: ['已取消', 'muted'] };
      var item = map[status] || [status || '未知', 'muted'];
      return pill(item[0], item[1]);
    }
    function jobPhase(phase) {
      var map = {
        prepare: '准备', download: '下载', verify: '校验', extract: '解压', initdb: '初始化数据目录',
        start: '启动服务', deps: '依赖检查', configure: '配置', make: '编译', install: '安装',
        dump: '导出数据', compress: '压缩', checksum: '校验', import: '导入', stop: '停止服务',
        remove: '清理文件', done: '完成'
      };
      return map[phase] || phase || '--';
    }
    function skeleton(tab) {
      var rows = tab === 'config' ? 7 : (tab === 'overview' ? 3 : 5);
      var head = '<div class="sm-sk-card"><div class="sm-skeleton sm-sk-head"></div><div class="sm-skeleton sm-sk-line" style="width:88%"></div><div class="sm-skeleton sm-sk-line" style="width:62%"></div></div>';
      var stats = '<div class="sm-sk-row">' + [0, 1, 2, 3].map(function () {
        return '<div class="sm-sk-card sm-sk-box"><div class="sm-skeleton sm-sk-head"></div><div class="sm-skeleton sm-sk-line" style="width:70%"></div></div>';
      }).join('') + '</div>';
      var body = '<div class="sm-sk-card"><div class="sm-skeleton sm-sk-head"></div>' + [0, 1, 2, 3, 4, 5, 6].slice(0, rows).map(function () {
        return '<div class="sm-sk-field"><div class="sm-skeleton sm-sk-line"></div><div class="sm-skeleton sm-sk-pill"></div></div>';
      }).join('') + '</div>';
      var extra = tab === 'install' || tab === 'monitor' ? stats : '';
      return '<div class="sm-view-skel" role="status" aria-label="加载中">' + head + extra + body + '</div>';
    }

    // ------------------------------------------------------------ 自绘控件
    // 下拉与勾选框全部用 div/button 实现：不出现原生下拉、系统复选框等系统控件。
    // 同时向元素暴露 .value / .checked / .disabled 属性，保持原有业务代码的读写方式不变。
    var openMenu = null;
    var menuOptionIndex = 0;

    function normalizeOptions(options) {
      return (options || []).map(function (item) {
        if (item && typeof item === 'object') {
          return {
            value: String(item.value == null ? '' : item.value),
            label: String(item.label == null ? item.value : item.label)
          };
        }
        return { value: String(item), label: String(item) };
      });
    }

    function optionHTML(item, attrs) {
      return '<button type="button" class="sm-option" data-value="' + esc(item.value) + '" data-label="' + esc(item.label) + '"' + (attrs || '') + '>' + esc(item.label) + '</button>';
    }

    function select(options, current, attrs) {
      var list = normalizeOptions(options);
      var selected = list[0] || { value: '', label: '' };
      for (var i = 0; i < list.length; i++) {
        if (String(list[i].value) === String(current)) { selected = list[i]; break; }
      }
      var src = list.map(function (item) { return optionHTML(item); }).join('');
      return '<div class="sm-select" data-sm-select role="combobox" tabindex="0" aria-haspopup="listbox" aria-expanded="false"' +
        ' data-value="' + esc(selected.value) + '"' + (attrs ? ' ' + attrs : '') + '>' +
        '<span class="sm-select-text">' + esc(selected.label) + '</span>' +
        '<span class="sm-select-caret">' + icon('chevronDown', 12) + '</span>' +
        '<span class="sm-select-src">' + src + '</span>' +
        '</div>';
    }

    function sourceOptions(el) {
      return Array.prototype.slice.call(el.querySelectorAll('.sm-select-src .sm-option'));
    }

    function emit(el, type) {
      var event;
      try { event = new Event(type, { bubbles: true }); }
      catch (e) {
        event = document.createEvent('HTMLEvents');
        event.initEvent(type, true, false);
      }
      el.dispatchEvent(event);
    }

    function setSelectValue(el, value, silent) {
      var opts = sourceOptions(el);
      var found = null;
      for (var i = 0; i < opts.length; i++) {
        if (String(opts[i].getAttribute('data-value')) === String(value)) { found = opts[i]; break; }
      }
      if (!found) return;
      var next = found.getAttribute('data-value') || '';
      var changed = String(el.getAttribute('data-value') || '') !== String(next);
      el.setAttribute('data-value', next);
      var text = el.querySelector('.sm-select-text');
      if (text) text.textContent = found.getAttribute('data-label') || found.textContent;
      if (changed && !silent) emit(el, 'change');
    }

    function setSelectOptions(el, options, current) {
      var list = normalizeOptions(options);
      var src = el.querySelector('.sm-select-src');
      if (!src) return;
      src.innerHTML = list.map(function (item) { return optionHTML(item); }).join('');
      var pick = list.length ? list[0].value : '';
      for (var i = 0; i < list.length; i++) {
        if (String(list[i].value) === String(current)) { pick = list[i].value; break; }
      }
      setSelectValue(el, pick, true);
    }

    function isSelectDisabled(el) { return el.getAttribute('aria-disabled') === 'true'; }

    function closeSelectMenu() {
      if (!openMenu) return;
      var menu = openMenu.menu;
      var el = openMenu.el;
      if (menu && menu.parentNode) menu.parentNode.removeChild(menu);
      if (el) {
        el.classList.remove('open');
        el.setAttribute('aria-expanded', 'false');
      }
      openMenu = null;
      document.removeEventListener('mousedown', onDocMouseDown, true);
      document.removeEventListener('keydown', onMenuKeydown, true);
      window.removeEventListener('scroll', onWindowScroll, true);
      window.removeEventListener('resize', closeSelectMenu);
    }

    function onDocMouseDown(event) {
      if (!openMenu) return;
      if (openMenu.menu.contains(event.target) || openMenu.el.contains(event.target)) return;
      closeSelectMenu();
    }

    function onWindowScroll(event) {
      if (!openMenu) return;
      if (openMenu.menu && event.target && openMenu.menu.contains(event.target)) return;
      closeSelectMenu();
    }

    function menuButtons() {
      return openMenu ? Array.prototype.slice.call(openMenu.menu.querySelectorAll('.sm-option')) : [];
    }

    function highlightMenu(index) {
      var buttons = menuButtons();
      if (!buttons.length) return;
      menuOptionIndex = (index + buttons.length) % buttons.length;
      buttons.forEach(function (button, i) {
        button.classList.toggle('active', i === menuOptionIndex);
        if (i === menuOptionIndex && button.scrollIntoView) {
          try { button.scrollIntoView({ block: 'nearest' }); } catch (e) {}
        }
      });
    }

    function chooseMenu(index) {
      if (!openMenu) return;
      var buttons = menuButtons();
      if (!buttons[index]) return;
      var el = openMenu.el;
      var value = buttons[index].getAttribute('data-value');
      closeSelectMenu();
      setSelectValue(el, value, false);
      try { el.focus(); } catch (e) {}
    }

    function onMenuKeydown(event) {
      if (!openMenu) return;
      var key = event.key;
      if (key === 'Escape') {
        event.preventDefault();
        var el = openMenu.el;
        closeSelectMenu();
        try { el.focus(); } catch (e) {}
        return;
      }
      if (key === 'ArrowDown') { event.preventDefault(); highlightMenu(menuOptionIndex + 1); return; }
      if (key === 'ArrowUp') { event.preventDefault(); highlightMenu(menuOptionIndex - 1); return; }
      if (key === 'Home') { event.preventDefault(); highlightMenu(0); return; }
      if (key === 'End') { event.preventDefault(); highlightMenu(menuButtons().length - 1); return; }
      if (key === 'Enter' || key === ' ') { event.preventDefault(); chooseMenu(menuOptionIndex); }
    }

    function openSelectMenu(el) {
      if (isSelectDisabled(el)) return;
      if (openMenu && openMenu.el === el) { closeSelectMenu(); return; }
      closeSelectMenu();
      var source = sourceOptions(el);
      if (!source.length) return;
      var current = el.getAttribute('data-value');
      var menu = document.createElement('div');
      menu.className = 'sm-select-menu';
      menu.setAttribute('role', 'listbox');
      var selectedIndex = 0;
      menu.innerHTML = source.map(function (option, index) {
        var selected = String(option.getAttribute('data-value')) === String(current);
        if (selected) selectedIndex = index;
        return '<button type="button" class="sm-option' + (selected ? ' active' : '') + '" role="option" data-index="' + index + '" data-value="' + esc(option.getAttribute('data-value')) + '" aria-selected="' + (selected ? 'true' : 'false') + '">' +
          '<span>' + esc(option.getAttribute('data-label') || option.textContent) + '</span>' +
          (selected ? '<span class="sm-option-check">' + icon('check', 12) + '</span>' : '') +
          '</button>';
      }).join('');
      var root = rootEl();
      if (!root) return;
      root.appendChild(menu);
      var rect = el.getBoundingClientRect();
      var width = Math.max(rect.width, 132);
      menu.style.minWidth = Math.round(width) + 'px';
      menu.style.left = Math.round(rect.left) + 'px';
      var menuH = menu.offsetHeight;
      var spaceBelow = window.innerHeight - rect.bottom;
      var top = rect.bottom + 4;
      if (spaceBelow < menuH + 8 && rect.top > menuH + 8) top = rect.top - menuH - 4;
      menu.style.top = Math.round(Math.max(8, top)) + 'px';
      el.classList.add('open');
      el.setAttribute('aria-expanded', 'true');
      openMenu = { menu: menu, el: el };
      menuOptionIndex = selectedIndex;
      menu.addEventListener('click', function (event) {
        var option = event.target && event.target.closest ? event.target.closest('.sm-option') : null;
        if (!option) return;
        event.preventDefault();
        chooseMenu(Number(option.getAttribute('data-index')) || 0);
      });
      document.addEventListener('mousedown', onDocMouseDown, true);
      document.addEventListener('keydown', onMenuKeydown, true);
      window.addEventListener('scroll', onWindowScroll, true);
      window.addEventListener('resize', closeSelectMenu);
    }

    function hydrateSelect(el) {
      if (el.__smSelectReady) return;
      el.__smSelectReady = true;
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
      Object.defineProperty(el, 'value', {
        configurable: true,
        get: function () { return el.getAttribute('data-value') || ''; },
        set: function (value) { setSelectValue(el, value, true); }
      });
      Object.defineProperty(el, 'disabled', {
        configurable: true,
        get: function () { return isSelectDisabled(el); },
        set: function (value) {
          if (value) { el.setAttribute('aria-disabled', 'true'); closeSelectMenu(); }
          else el.removeAttribute('aria-disabled');
        }
      });
      if (!el.getAttribute('data-value')) {
        var opts = sourceOptions(el);
        if (opts.length) setSelectValue(el, opts[0].getAttribute('data-value'), true);
      }
      el.addEventListener('click', function (event) {
        event.preventDefault();
        openSelectMenu(el);
      });
      el.addEventListener('keydown', function (event) {
        if (isSelectDisabled(el)) return;
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!openMenu || openMenu.el !== el) { openSelectMenu(el); return; }
          if (event.key === 'ArrowUp') highlightMenu(menuOptionIndex - 1);
          if (event.key === 'ArrowDown') highlightMenu(menuOptionIndex + 1);
        }
        if (event.key === 'Escape') closeSelectMenu();
      });
    }

    function checkbox(options) {
      options = options || {};
      return '<button type="button" class="sm-check" data-sm-check role="checkbox" aria-checked="' + (options.checked ? 'true' : 'false') + '"' +
        (options.disabled ? ' aria-disabled="true"' : '') + (options.attrs ? ' ' + options.attrs : '') + '>' +
        '<span class="sm-check-box">' + icon('check', 11) + '</span>' +
        '<span class="sm-check-text">' + (options.label || '') + '</span>' +
        '</button>';
    }

    function hydrateCheck(el) {
      if (el.__smCheckReady) return;
      el.__smCheckReady = true;
      var isChecked = function () { return el.getAttribute('aria-checked') === 'true'; };
      Object.defineProperty(el, 'checked', {
        configurable: true,
        get: isChecked,
        set: function (value) { el.setAttribute('aria-checked', value ? 'true' : 'false'); }
      });
      Object.defineProperty(el, 'disabled', {
        configurable: true,
        get: function () { return el.getAttribute('aria-disabled') === 'true'; },
        set: function (value) {
          if (value) el.setAttribute('aria-disabled', 'true');
          else el.removeAttribute('aria-disabled');
        }
      });
      el.addEventListener('click', function (event) {
        event.preventDefault();
        if (el.getAttribute('aria-disabled') === 'true') return;
        el.setAttribute('aria-checked', isChecked() ? 'false' : 'true');
        emit(el, 'change');
      });
    }

    function hydrate(scope) {
      if (!scope || !scope.querySelectorAll) return;
      var nodes = [];
      if (scope.matches) {
        if (scope.matches('[data-sm-select]') || scope.matches('[data-sm-check]')) nodes.push(scope);
      }
      Array.prototype.push.apply(nodes, scope.querySelectorAll('[data-sm-select], [data-sm-check]'));
      nodes.forEach(function (node) {
        if (node.hasAttribute('data-sm-select')) hydrateSelect(node);
        if (node.hasAttribute('data-sm-check')) hydrateCheck(node);
      });
    }

    return {
      icon: icon, toast: toast, modal: modal, confirm: confirm,
      pill: pill, badge: badge, kv: kv, empty: empty, errorBox: errorBox,
      progress: progress, jobStatus: jobStatus, jobPhase: jobPhase, skeleton: skeleton,
      select: select, setSelectOptions: setSelectOptions, checkbox: checkbox, hydrate: hydrate,
      closeSelectMenu: closeSelectMenu
    };
  })();
  // ---------------------------------------------------------------- 外壳与路由
  var Views = {};
  var jobBadgeTimer = 0;

  function shell() {
    var root = rootEl();
    if (!root) return;
    root.innerHTML =
      '<div class="sm-shell">' +
      '<header class="sm-topbar">' +
      '<div class="sm-instance" id="smInstanceChip"></div>' +
      '<span class="sm-badge info" id="smDemoBadge" style="display:none">演示数据</span>' +
      '<span class="sm-spacer"></span>' +
      '<div class="sm-top-actions">' +
      '<button class="sm-btn sm ghost" data-act="jobs" title="查看进行中的任务">' + UI.icon('clock', 14) + '<span class="sm-btn-text">任务中心</span>' +
      '<span class="sm-badge" id="smJobCount" style="display:none;margin-left:2px">0</span></button>' +
      '<button class="sm-btn sm ghost" data-act="refresh" title="刷新当前页">' + UI.icon('refresh', 14) + '<span class="sm-btn-text">刷新</span></button>' +
      '<button class="sm-close" data-act="closePlugin" title="关闭插件" aria-label="关闭插件">' + UI.icon('x', 16) + '</button>' +
      '</div>' +
      '<div class="sm-top-progress" id="smTopProgress"><i></i></div>' +
      '</header>' +
      '<nav class="sm-tabs" id="smTabs" role="tablist" aria-label="数据库管理器页签"></nav>' +
      '<main class="sm-content" id="smContent"></main>' +
      '<div class="sm-toast-wrap" id="smToasts"></div>' +
      '</div>';
    if (MOCK) {
      var demo = $('#smDemoBadge');
      if (demo) {
        demo.style.display = '';
        demo.textContent = FRESH ? '演示 · 未安装' : '演示数据 · mock=1';
      }
    }
    renderTabs();
    syncTopbarInstance();
    bind();
  }

  function currentVersionInfo() {
    for (var i = 0; i < state.versions.length; i++) {
      if (state.versions[i].v === state.current) return state.versions[i];
    }
    return null;
  }
  function isRunning(info) {
    return !!(info && (info.running || info.status === 'running'));
  }

  function renderTabs() {
    var nav = $('#smTabs');
    if (!nav) return;
    var build = (typeof window.__SM_BUILD__ === 'object' && window.__SM_BUILD__) || {};
    // 首次创建后，后续只原地更新（页签节点必须稳定，避免 e2e/用户点击时 DOM 被替换）
    if (!nav.querySelector('.sm-tab')) {
      nav.innerHTML = TABS.map(function (tab) {
        return '<button class="sm-tab" data-tab="' + tab.id + '" role="tab" aria-selected="false"><span class="sm-tab-label">' + tab.label + '</span></button>';
      }).join('') +
        '<span class="sm-tabs-meta"></span>';
    }
    var cnt = { database: 0, user: 0 };
    var info = currentVersionInfo();
    if (info) {
      cnt.database = Number(info.dbs) || 0;
      cnt.user = Number(info.users) || 0;
    }
    TABS.forEach(function (tab) {
      var node = nav.querySelector('.sm-tab[data-tab="' + tab.id + '"]');
      if (!node) return;
      var active = state.tab === tab.id;
      node.classList.toggle('active', active);
      node.setAttribute('aria-selected', active ? 'true' : 'false');
      var badge = node.querySelector('.sm-tab-cnt');
      var count = cnt[tab.id] || 0;
      if (count) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'sm-tab-cnt';
          node.appendChild(badge);
        }
        badge.textContent = String(count);
      } else if (badge) {
        badge.parentNode.removeChild(badge);
      }
    });
    var meta = nav.querySelector('.sm-tabs-meta');
    if (meta) {
      meta.setAttribute('title', '前端构建 ' + (build.built_at || ''));
      meta.textContent = 'v' + (build.version || '0.0.0') + (build.hash ? ' · ' + build.hash : '');
    }
  }

  function syncTopbarInstance() {
    var chip = $('#smInstanceChip');
    if (!chip) return;
    var info = currentVersionInfo();
    if (!info) {
      chip.innerHTML = '<span class="sm-instance-dot"></span><div class="sm-instance-text">' +
        '<span class="sm-instance-title">尚未安装 MySQL 实例</span>' +
        '<span class="sm-instance-meta">单实例 · 面板标准路径 · 端口 3306</span></div>';
      return;
    }
    var running = isRunning(info);
    chip.innerHTML = '<span class="sm-instance-dot' + (running ? ' on' : '') + '"></span>' +
      '<div class="sm-instance-text"><span class="sm-instance-title">MySQL ' + esc(info.patch || info.v) + '</span>' +
      '<span class="sm-instance-meta">端口 ' + esc(info.port || 3306) + ' · socket ' + esc(info.socket || '/tmp/mysql.sock') + '</span></div>' +
      (info.lts ? '<span class="sm-badge info">LTS</span>' : '') +
      (info.is_eol ? '<span class="sm-badge err">EOL</span>' : '') +
      '<span class="sm-badge ' + (running ? 'ok' : 'muted') + '">' + (running ? '运行中' : '已停止') + '</span>';
  }

  function resetVersionScoped() {
    state.data = {};
    state.dataVer = {};
    state.tabError = {};
    state.db = {
      sub: 'list', search: '', sort: 'size', detail: null, detailError: null,
      query: { sql: '', db: '', limit: 200, result: null, error: null, running: false },
      lastOutput: null
    };
    state.user = { search: '', grants: null, grantsFor: null };
    state.backup = { filter: 'all', jobId: '', job: null, jobTail: [], jobTimer: 0, schedule: null, scheduleError: null };
    state.config = {
      pending: {}, open: {}, kbOpen: {}, expanded: false,
      runtime: null, runtimeQuery: '', runtimeLoading: false, saveResult: null
    };
    state.monitor = { range: state.monitor.range, snapshot: null, diagnose: null, slow: null, repl: null };
    state.log = { kind: state.log.kind, lines: state.log.lines, autoScroll: true, query: '', file: '', autoTimer: 0 };
    stopViewTimers();
  }

  function stopViewTimers() {
    ['install', 'backup'].forEach(function (key) {
      if (state[key] && state[key].jobTimer) {
        clearInterval(state[key].jobTimer);
        state[key].jobTimer = 0;
      }
    });
    if (state.log.autoTimer) { clearInterval(state.log.autoTimer); state.log.autoTimer = 0; }
    Object.keys(state.jobWatch).forEach(function (key) {
      clearInterval(state.jobWatch[key]);
      delete state.jobWatch[key];
    });
  }

  function switchTab(tab, options) {
    options = options || {};
    if (!Views[tab]) tab = 'overview';
    if (state.tab === tab && !options.force) return;
    state.tab = tab;
    stopViewTimers();
    if (window.SMCharts) SMCharts.destroyAll();
    $$('#smTabs .sm-tab').forEach(function (node) {
      var active = node.getAttribute('data-tab') === tab;
      node.classList.toggle('active', active);
      node.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    var content = $('#smContent');
    if (!content) return;
    content.innerHTML = UI.skeleton(tab);
    content.scrollTop = 0;
    state.tabError = state.tabError || {};
    delete state.tabError[tab];
    var view = Views[tab];
    if (view.needsVersion && !state.current) {
      renderTab();
      return;
    }
    var seq = ++state.seq;
    topLoading(true);
    Promise.resolve().then(function () {
      return view.load();
    }).then(function () {
      if (seq !== state.seq) return;
      renderTab();
    }).catch(function (error) {
      if (seq !== state.seq) return;
      state.tabError[tab] = error && error.message ? error.message : String(error);
      renderTab();
    }).then(function () {
      topLoading(false);
    });
  }

  function renderTab() {
    var content = $('#smContent');
    if (!content) return;
    var tab = state.tab;
    var view = Views[tab];
    if (!view) return;
    if (view.needsVersion && !state.current) {
      content.innerHTML = '<div class="sm-view">' +
        '<div class="sm-card"><div class="sm-card-body">' +
        UI.empty({
          icon: UI.icon('database', 30),
          title: '还没有安装 MySQL 实例',
          text: '单实例模式下，服务、数据库、用户、备份、配置、监控与日志都作用于同一个面板标准路径实例。先到「安装」页创建它。',
          actions: '<button class="sm-btn primary" data-act="gotoInstall">' + UI.icon('download', 13) + '去安装 MySQL 8.4 LTS</button>'
        }) +
        '</div></div></div>';
      return;
    }
    var error = state.tabError[tab];
    if (error) {
      content.innerHTML = '<div class="sm-view"><div class="sm-card"><div class="sm-card-body">' +
        UI.errorBox(error, '「' + tabLabel(tab) + '」加载失败') +
        '<div class="sm-row" style="margin-top:12px;flex-wrap:wrap">' +
        '<button class="sm-btn primary" data-act="retry">' + UI.icon('refresh', 13) + '重试</button>' +
        '<button class="sm-btn" data-act="jobs">查看任务中心</button>' +
        '<span class="sm-hint">接口返回失败时页面不会白屏，错误原因已显示在上方。</span>' +
        '</div></div></div></div>';
      return;
    }
    var html;
    try {
      html = view.render();
    } catch (renderError) {
      content.innerHTML = '<div class="sm-view"><div class="sm-card"><div class="sm-card-body">' +
        UI.errorBox('页面渲染异常：' + (renderError.message || renderError), '渲染失败') +
        '<div class="sm-row" style="margin-top:12px"><button class="sm-btn primary" data-act="retry">重新加载</button></div>' +
        '</div></div></div>';
      return;
    }
    content.innerHTML = html;
    UI.hydrate(content);
    content.classList.remove('sm-anim');
    void content.offsetWidth;
    content.classList.add('sm-anim');
    if (view.afterRender) {
      try { view.afterRender(); } catch (afterError) { UI.toast('页面初始化失败：' + (afterError.message || afterError), 'err'); }
    }
    // 页签内容高度变化后，重新确认弹层尺寸/居中（嵌入模式内部为 no-op）
    scheduleLayerSync(60);
  }
  function tabLabel(tab) {
    for (var i = 0; i < TABS.length; i++) if (TABS[i].id === tab) return TABS[i].label;
    return tab;
  }

  function loadVersions() {
    return api('versions').then(function (data) {
      syncVersionsFrom(data || {});
    });
  }

  function refreshJobBadge() {
    if (document.visibilityState === 'hidden') return;
    api('job_list', { status: 'running' }).then(function (data) {
      var list = (data && data.jobs) || [];
      var badge = $('#smJobCount');
      if (!badge) return;
      badge.textContent = list.length;
      badge.style.display = list.length ? 'inline-block' : 'none';
      badge.className = 'sm-badge ' + (list.length ? 'warn' : '');
    }).catch(function () {});
  }
  // ---------------------------------------------------------------- 任务进度组件
  function stopPanelWatch(jobId) {
    var key = 'panel:' + jobId;
    if (state.jobWatch[key]) {
      clearInterval(state.jobWatch[key]);
    }
    delete state.jobWatch[key];
  }

  // 把任务进度渲染进指定容器并轮询；onDone 在任务结束时回调一次
  function mountJobPanel(container, jobId, label, onDone) {
    if (!container || !jobId) return;
    stopPanelWatch(jobId);
    container.innerHTML =
      '<div class="sm-job-panel">' +
      '<div class="sm-job-head">' +
      '<span data-jp-status class="sm-tag warn">进行中</span>' +
      '<span data-jp-title class="sm-small">' + esc(label || '任务') + '</span>' +
      '<span class="sm-monospacer" style="flex:1"></span>' +
      '<span data-jp-phase class="sm-muted sm-small"></span>' +
      '<button class="sm-btn xs danger" data-act="cancelJob" data-job="' + esc(jobId) + '">取消</button>' +
      '</div>' +
      '<div style="padding:10px 12px 4px" data-jp-progress>' + UI.progress(0) + '</div>' +
      '<pre class="sm-log sm-job-log" data-jp-log></pre>' +
      '</div>';
    var statusEl = container.querySelector('[data-jp-status]');
    var phaseEl = container.querySelector('[data-jp-phase]');
    var progressEl = container.querySelector('[data-jp-progress]');
    var logEl = container.querySelector('[data-jp-log]');
    var cancelBtn = container.querySelector('[data-act="cancelJob"]');
    var finished = false;
    var render = function (payload) {
      if (!payload) return;
      var jobState = payload.state || {};
      var status = jobState.status || 'running';
      var progress = Math.round(jobState.progress || 0);
      statusEl.textContent = { running: '进行中', done: '已完成', failed: '失败', cancelled: '已取消' }[status] || status;
      statusEl.className = 'sm-tag ' + ({ done: 'ok', failed: 'err', cancelled: 'muted' }[status] || 'warn');
      phaseEl.textContent = UI.jobPhase(jobState.phase) + (jobState.message ? ' · ' + jobState.message : '');
      progressEl.innerHTML = UI.progress(progress, status === 'failed' ? 'err' : (status === 'cancelled' ? 'warn' : ''));
      var tail = payload.tail || [];
      logEl.textContent = tail.join('\n') || '等待日志输出…';
      logEl.scrollTop = logEl.scrollHeight;
      if (status !== 'running') {
        if (cancelBtn) cancelBtn.remove();
        if (!finished) {
          finished = true;
          stopPanelWatch(jobId);
          if (status === 'done') UI.toast('任务完成：' + (label || jobId), 'ok');
          else if (status === 'failed') UI.toast('任务失败：' + (jobState.error || '未知原因'), 'err');
          if (onDone) onDone(status);
        }
      }
    };
    var poll = function () {
      api('job_state', { job_id: jobId }).then(function (payload) {
        render(payload);
      }).catch(function (error) {
        stopPanelWatch(jobId);
        if (logEl) logEl.textContent = (logEl.textContent || '') + '\n[前端] 任务状态获取失败：' + (error.message || error);
      });
    };
    poll();
    state.jobWatch['panel:' + jobId] = setInterval(poll, 1200);
  }

  function afterJobDone() {
    loadVersions().catch(function () {});
    refreshJobBadge();
    if (Views[state.tab] && Views[state.tab].onJobDone) {
      try { Views[state.tab].onJobDone(); } catch (e) {}
    }
  }

  // ---------------------------------------------------------------- 任务中心抽屉
  function jobsDrawerOpen() {
    return !!(state.drawer && state.drawer.mask && state.drawer.mask.isConnected);
  }
  function openJobsDrawer() {
    if (jobsDrawerOpen()) return;
    var mask = document.createElement('div');
    mask.className = 'sm-mask drawer';
    mask.innerHTML =
      '<div class="sm-drawer">' +
      '<div class="sm-drawer-head">' + UI.icon('clock', 15) + '任务中心' +
      '<span class="sm-spacer"></span><span class="sm-muted sm-small">每 2 秒自动刷新</span>' +
      '<button class="sm-btn xs ghost" data-close title="关闭">' + UI.icon('x', 13) + '</button></div>' +
      '<div class="sm-drawer-body" style="display:flex;flex-direction:column;gap:10px">' +
      '<div class="sm-chips" id="smJobFilters"></div>' +
      '<div id="smJobList" class="sm-table-wrap" style="max-height:34%;border:1px solid var(--sm-line);border-radius:8px"></div>' +
      '<div id="smJobDetail" style="flex:1;min-height:0;display:flex;flex-direction:column;gap:8px"></div>' +
      '</div></div>';
    rootEl().appendChild(mask);
    state.drawer = { mask: mask, filter: 'all', job: '', timer: 0 };
    mask.addEventListener('click', function (event) {
      if (event.target === mask || (event.target.closest && event.target.closest('[data-close]'))) closeJobsDrawer();
    });
    loadJobsDrawer();
    state.drawer.timer = setInterval(loadJobsDrawer, 2000);
  }
  function closeJobsDrawer() {
    if (!state.drawer) return;
    if (state.drawer.timer) clearInterval(state.drawer.timer);
    if (state.drawer.mask) state.drawer.mask.remove();
    state.drawer = null;
  }
  function renderJobFilters() {
    if (!state.drawer) return;
    var filters = [['all', '全部'], ['running', '进行中'], ['failed', '失败'], ['install', '安装'], ['build', '构建'], ['backup', '备份'], ['restore', '恢复']];
    var box = $('#smJobFilters');
    if (!box) return;
    box.innerHTML = filters.map(function (f) {
      return '<button class="sm-chip' + (state.drawer.filter === f[0] ? ' active' : '') + '" data-act="jobFilter" data-filter="' + f[0] + '">' + f[1] + '</button>';
    }).join('');
  }
  function jobParamsForFilter(filter) {
    if (filter === 'all') return {};
    if (filter === 'running' || filter === 'failed') return { status: filter };
    return { kind: filter };
  }
  function loadJobsDrawer() {
    if (!state.drawer) return;
    renderJobFilters();
    api('job_list', jobParamsForFilter(state.drawer.filter)).then(function (data) {
      if (!state.drawer) return;
      var list = (data && data.jobs) || [];
      var box = $('#smJobList');
      if (!box) return;
      if (!list.length) {
        box.innerHTML = '<div class="sm-table-empty">没有符合条件的任务</div>';
      } else {
        box.innerHTML = '<table class="sm-table"><thead><tr><th>任务</th><th style="width:82px">状态</th><th style="width:58px">进度</th><th style="width:64px">版本</th></tr></thead><tbody>' +
          list.map(function (job) {
            var st = job.status || 'running';
            var selected = state.drawer.job === job.job_id ? ' class="is-selected"' : '';
            return '<tr' + selected + ' data-act="jobSelect" data-job="' + esc(job.job_id) + '" style="cursor:pointer"><td><div class="sm-ellipsis" style="font-weight:500">' + esc(job.title || job.job_id) + '</div><div class="sm-muted" style="font-size:10.5px">' + esc(job.job_id) + '</div></td>' +
              '<td>' + UI.jobStatus(st) + '</td><td class="num">' + Math.round(job.progress || 0) + '%</td><td class="mono">' + esc(job.ver || '--') + '</td></tr>';
          }).join('') + '</tbody></table>';
      }
      if (!state.drawer.job && list.length) state.drawer.job = list[0].job_id;
      renderJobDetail();
    }).catch(function (error) {
      var box = $('#smJobList');
      if (box) box.innerHTML = '<div class="sm-table-empty">任务列表加载失败：' + esc(error.message || error) + '</div>';
    });
  }
 function renderJobDetail() {
    if (!state.drawer || !state.drawer.job) {
      var emptyBox = $('#smJobDetail');
      if (emptyBox) emptyBox.innerHTML = '<div class="sm-empty"><div class="sm-empty-text">在上方选择一个任务查看进度与日志。</div></div>';
      return;
    }
    var jobId = state.drawer.job;
    api('job_state', { job_id: jobId }).then(function (payload) {
      if (!state.drawer || state.drawer.job !== jobId) return;
      var box = $('#smJobDetail');
      if (!box) return;
      var jobState = (payload && payload.state) || {};
      var status = jobState.status || 'running';
      var tail = (payload && payload.tail) || [];
      box.innerHTML =
        '<div class="sm-row" style="flex-wrap:wrap;gap:8px">' +
        UI.jobStatus(status) +
        '<span class="sm-small sm-muted">阶段：' + esc(UI.jobPhase(jobState.phase)) + '</span>' +
        '<span class="sm-small sm-muted">开始：' + fmtTs(jobState.started_at) + '</span>' +
        '<span class="sm-spacer"></span>' +
        (status === 'running' ? '<button class="sm-btn xs danger" data-act="jobCancel" data-job="' + esc(jobId) + '">取消任务</button>' : '') +
        '</div>' +
        '<div>' + UI.progress(Math.round(jobState.progress || 0), status === 'failed' ? 'err' : '') + '</div>' +
        (jobState.message ? '<div class="sm-small sm-muted">' + esc(jobState.message) + '</div>' : '') +
        (jobState.error ? '<div class="sm-error-box">' + esc(jobState.error) + '</div>' : '') +
        '<pre class="sm-log" style="flex:1;min-height:180px;max-height:none">' + esc(tail.join('\n') || '等待日志输出…') + '</pre>';
      var log = box.querySelector('pre');
      if (log) log.scrollTop = log.scrollHeight;
    }).catch(function (error) {
      var box = $('#smJobDetail');
      if (box) box.innerHTML = '<div class="sm-error-box">任务状态读取失败：' + esc(error.message || error) + '</div>';
    });
  }

  // ---------------------------------------------------------------- 面板融合/启动
  // 面板弹层用 auto 高度按「初始内容」做垂直居中；内容长高后 layer 的 top/height 不会更新，
  // 表现为弹层整体偏下、底部被视口截断。宿主没有 layui 全局，只能直接改 DOM 样式：
  //   h = clamp(560, round(vh*0.86), vh-60)，layer 居中并固定高度，内容区内部滚动。
  var layerSyncTimer = 0;

  function scheduleLayerSync(delay) {
    var root = rootEl();
    if (!root || !root.classList.contains('sm-embedded')) return;
    if (layerSyncTimer) clearTimeout(layerSyncTimer);
    layerSyncTimer = setTimeout(function () {
      layerSyncTimer = 0;
      syncEmbeddedLayer();
    }, delay == null ? 80 : delay);
  }

  function syncEmbeddedLayer() {
    var root = rootEl();
    if (!root || !root.classList.contains('sm-embedded')) return;
    var layer = root.closest ? root.closest('.layui-layer') : null;
    if (!layer || !layer.style) return;
    var content = layer.querySelector('.layui-layer-content');
    if (!content) return;
    var title = layer.querySelector('.layui-layer-title');
    var vh = Math.max(320, window.innerHeight || document.documentElement.clientHeight || 0);
    var vw = Math.max(320, window.innerWidth || document.documentElement.clientWidth || 0);
    var titleH = title && title.getBoundingClientRect ? Math.round(title.getBoundingClientRect().height) : 0;
    if (!titleH) titleH = 42;
    var h = Math.round(vh * 0.86);
    h = Math.max(560, h);
    h = Math.min(h, vh - 60);
    if (!(h > 0)) h = Math.max(360, vh - 90);
    var contentH = Math.max(160, h - titleH);
    layer.style.marginTop = '0px';
    layer.style.height = h + 'px';
    layer.style.top = Math.max(16, Math.round((vh - h) / 2)) + 'px';
    // 宽度：1000px，水平居中；视口不足时取 vw-40，保证 left + width <= vw
    var layerW = Math.min(1000, Math.max(280, vw - 40));
    layer.style.width = layerW + 'px';
    layer.style.left = Math.round((vw - layerW) / 2) + 'px';
    content.style.height = contentH + 'px';
    content.style.overflow = 'auto';
    root.style.setProperty('--sm-viewport-h', contentH + 'px');
    // 填满内容区，避免固定高度后在底部留下空白；宽度跟随弹层
    root.style.height = contentH + 'px';
    root.style.width = '100%';
    var shell = root.querySelector('.sm-shell');
    if (shell) {
      shell.style.height = '100%';
      shell.style.width = '100%';
    }
    // 弹层宽度变化后重新选择响应式档位（1000px 命中 lg 宽档）
    syncWidthClass();
  }

  function syncViewportHeight() {
    var root = rootEl();
    if (!root) return;
    if (root.classList.contains('sm-embedded')) {
      syncEmbeddedLayer();
      return;
    }
    // 非嵌入（mock / 独立打开）保持原行为
    root.style.setProperty('--sm-viewport-h', Math.max(240, Math.round(window.innerHeight - 32)) + 'px');
  }

  // 按插件实际宽度切换档位：面板弹层约 700px 走窄档，独立演示页走宽档。
  function syncWidthClass() {
    var root = rootEl();
    if (!root) return;
    var width = root.clientWidth || 0;
    if (!width && root.getBoundingClientRect) width = root.getBoundingClientRect().width || 0;
    var next = width >= 960 ? 'sm-w-lg' : (width >= 760 ? 'sm-w-md' : 'sm-w-sm');
    ['sm-w-sm', 'sm-w-md', 'sm-w-lg'].forEach(function (name) {
      root.classList.toggle(name, name === next);
    });
  }

  var viewportBound = false;
  function bindViewport() {
    if (viewportBound) return;
    viewportBound = true;
    var resize = function () { syncViewportHeight(); syncWidthClass(); };
    window.addEventListener('resize', resize);
    // 与 top/height 一起做一次防抖重算，覆盖面板在 resize 后的二次布局
    window.addEventListener('resize', function () { scheduleLayerSync(100); });
    if (typeof ResizeObserver === 'function') {
      try {
        var observer = new ResizeObserver(function () { syncWidthClass(); });
        observer.observe(rootEl());
      } catch (e) {}
    }
    setTimeout(resize, 120);
    setTimeout(resize, 600);
  }

  // 动态插入的 DOM（弹窗/权限面板等）自动补齐自绘控件的属性与交互
  function watchHydration(root) {
    if (typeof MutationObserver !== 'function' || !root) return;
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        Array.prototype.forEach.call(mutation.addedNodes, function (node) {
          if (node.nodeType === 1) UI.hydrate(node);
        });
      });
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  // 关闭插件：面板里关闭所在 .layui-layer；独立演示页尝试 window.close() 并给出提示。
  function closePlugin() {
    var root = rootEl();
    var layer = root && root.closest ? root.closest('.layui-layer') : null;
    if (layer) {
      var closeBtn = layer.querySelector('.layui-layer-setwin .layui-layer-close') || layer.querySelector('.layui-layer-close');
      if (closeBtn) {
        try { closeBtn.click(); return; } catch (e) {}
      }
      try {
        if (window.layer && typeof window.layer.closeAll === 'function') { window.layer.closeAll(); return; }
      } catch (e) {}
      try {
        if (window.parent && window.parent !== window) { window.parent.postMessage('closePlugin', '*'); return; }
      } catch (e) {}
    }
    try { window.close(); } catch (e) {}
    setTimeout(function () {
      if (window.closed) return;
      UI.toast(MOCK ? '演示模式：真实面板中此按钮会关闭插件弹层' : '当前页面无法自动关闭，请使用面板右上角关闭', 'info');
    }, 40);
  }

  function startApp(root) {
    ROOT = root;
    var embedded = !!(root.closest && (root.closest('.layui-layer') || root.closest('.bt-plugin-body') || root.closest('.plugin-body')));
    root.classList.add(embedded ? 'sm-embedded' : 'sm-standalone');
    if (!embedded) {
      document.documentElement.classList.add('sm-standalone-html');
      if (document.body) document.body.classList.add('sm-standalone-page');
      document.title = '数据库管理器 - 宝塔面板';
    }
    shell();
    syncWidthClass();
    syncViewportHeight();
    if (embedded) {
      // 面板的 success 回调可能晚于本脚本执行，并会重置 content 内联样式；
      // 在多个时点重复校正，确保最终 top/height 以我们的计算为准。
      [0, 80, 260, 800, 1600].forEach(function (delay) {
        setTimeout(function () { syncEmbeddedLayer(); }, delay);
      });
    }
    bindViewport();
    watchHydration(root);
    // 自绘关闭按钮已就绪后才隐藏面板原生 X；脚本异常时面板 X 保持可用
    root.setAttribute('data-sm-ready', '1');
    loadVersions().then(function () {
      switchTab(state.tab, { force: true });
      refreshJobBadge();
      if (jobBadgeTimer) clearInterval(jobBadgeTimer);
      jobBadgeTimer = setInterval(refreshJobBadge, 8000);
    }).catch(function (error) {
      var content = $('#smContent');
      if (content) {
        content.innerHTML = '<div class="sm-view"><div class="sm-card"><div class="sm-card-body">' +
          UI.errorBox(error.message || String(error), '无法读取 MySQL 实例列表') +
          '<div class="sm-info-box" style="margin-top:12px">' +
          '请确认插件后端已正确安装（sql_manager_main.py 可被面板加载），或检查面板会话是否过期。' +
          '</div>' +
          '<div class="sm-row" style="margin-top:12px">' +
          '<button class="sm-btn primary" data-act="retry">' + UI.icon('refresh', 13) + '重试</button>' +
          '<span class="sm-hint">提示：URL 加 <code>?mock=1</code> 可离线查看完整演示。</span>' +
          '</div></div></div></div>';
      }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { refreshJobBadge(); syncViewportHeight(); }
    });
    window.__SM = { state: state, api: api, switchTab: switchTab, views: Views, close: closePlugin };
  }

  function boot() {
    var existing = document.getElementById('sm-root');
    if (existing) { startApp(existing); return; }
    // 面板可能先执行脚本、后挂载 DOM：只用观察者等待 #sm-root，绝不向 body 另建根节点
    var started = false;
    var timer = 0;
    var finish = function (root) {
      if (started || !root) return;
      started = true;
      if (timer) clearInterval(timer);
      observer.disconnect();
      startApp(root);
    };
    var observer = new MutationObserver(function () {
      var root = document.getElementById('sm-root');
      if (root) finish(root);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    var tries = 0;
    timer = setInterval(function () {
      var root = document.getElementById('sm-root');
      if (root) finish(root);
      else if (++tries > 400) { clearInterval(timer); observer.disconnect(); }
    }, 50);
  }

  // ---------------------------------------------------------------- 视图公共片段
  function card(title, body, headRight, cls) {
    return '<div class="sm-card ' + (cls || '') + '">' +
      (title ? '<div class="sm-card-head">' + title + (headRight ? '<span class="sm-spacer"></span>' + headRight : '') + '</div>' : '') +
      '<div class="sm-card-body">' + body + '</div></div>';
  }
  function sectionTitle(text) {
    return '<div class="sm-section-title">' + esc(text) + '</div>';
  }
  function selectHtml(options, current, attrs) {
    // 统一走自绘下拉（无原生 select 元素）
    return UI.select(options, current, attrs);
  }
  function noDataTable(cols, text) {
    return '<table class="sm-table"><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody><tr><td colspan="' + cols.length + '" class="sm-table-empty">' + esc(text) + '</td></tr></tbody></table>';
  }
  function emptyCard(options) {
    return '<div class="sm-card"><div class="sm-card-body">' + UI.empty(options) + '</div></div>';
  }
  function currentData(key) {
    return state.data[key] || {};
  }
  function syncVersionsFrom(data) {
    if (!data) return;
    var list = Array.isArray(data.versions) ? data.versions : null;
    if (!list && data.instance) list = [data.instance];
    if (!list) {
      if (data.count === 0) list = [];
      else return;
    }
    // 单实例：只用第 1 个实例；旧后端返回多个时取运行中的第一个
    var inst = data.instance || null;
    if (!inst) {
      list.forEach(function (v) { if (!inst && (v.running || v.status === 'running')) inst = v; });
      inst = inst || list[0] || null;
    }
    state.versions = list.length ? [inst] : [];
    state.current = inst ? inst.v : null;
    renderTabs();
    syncTopbarInstance();
  }

  // ---------------------------------------------------------------- 概览（单实例）
  function overviewInstance() {
    var data = state.data.overview || {};
    return data.instance || (data.versions && data.versions[0]) || null;
  }

  function overviewInstanceHTML(info) {
    if (!info) {
      return '<div class="sm-card sm-instance-card"><div class="sm-card-body">' +
        UI.empty({
          icon: UI.icon('database', 30),
          title: '尚未安装 MySQL 实例',
          text: '插件按面板标准路径管理唯一实例：/www/server/mysql → /www/server/data，socket /tmp/mysql.sock，端口 3306。安装后自动接管面板原生「数据库」功能。',
          actions: '<button class="sm-btn primary" data-act="gotoInstall">' + UI.icon('download', 13) + '安装 MySQL 8.4 LTS</button>'
        }) + '</div></div>';
    }
    var running = isRunning(info);
    var stats = [
      { label: '实例状态', value: running ? '运行中' : '已停止' },
      { label: '端口', value: String(info.port || 3306) },
      { label: 'Socket', value: info.socket || '/tmp/mysql.sock', mono: true },
      { label: '数据目录', value: info.datadir || '/www/server/data', mono: true },
      { label: '数据库', value: info.dbs == null ? '--' : String(info.dbs) },
      { label: '用户', value: info.users == null ? '--' : String(info.users) },
      { label: '数据量', value: fmtBytes(info.size) },
      { label: '运行时长', value: running ? fmtDuration(info.uptime) : '--' }
    ];
    return '<div class="sm-card sm-instance-card"><div class="sm-card-body">' +
      '<div class="sm-instance-head">' +
      '<span class="sm-status-orb' + (running ? '' : ' off') + '"></span>' +
      '<div style="min-width:0"><div class="sm-instance-name">MySQL ' + esc(info.patch || info.v) +
      (info.lts ? UI.pill('LTS', 'info') : '') + (info.is_eol ? UI.pill('EOL', 'err') : '') +
      UI.pill(running ? '运行中' : '已停止', running ? 'ok' : 'muted') + '</div>' +
      '<div class="sm-instance-sub">' + (info.origin === 'source' ? '源码构建' : '官方二进制') +
      ' · 面板标准路径 ' + esc(info.basedir || '/www/server/mysql') + ' · 单实例管理</div></div>' +
      '<span class="sm-spacer"></span>' +
      '<div class="sm-row" style="flex-wrap:wrap">' +
      '<button class="sm-btn sm" data-act="gotoService">' + UI.icon('power', 13) + '服务</button>' +
      '<button class="sm-btn sm" data-act="gotoConfig">' + UI.icon('settings', 13) + '配置</button>' +
      '<button class="sm-btn sm ghost" data-act="refresh">' + UI.icon('refresh', 13) + '刷新</button>' +
      '</div></div>' +
      '<div class="sm-instance-stats">' + stats.map(function (stat) {
        return '<div class="sm-instance-stat"><div class="label">' + esc(stat.label) + '</div>' +
          '<div class="value' + (stat.mono ? ' mono' : '') + '" title="' + esc(stat.value) + '">' + esc(stat.value) + '</div></div>';
      }).join('') + '</div></div></div>';
  }

  function panelIntegrationHTML() {
    var p = state.data.panel;
    var err = state.data.panelError;
    if (err) {
      return '<div class="sm-card"><div class="sm-card-head">' + UI.icon('plug', 15) + '面板集成<span class="sm-spacer"></span>' + UI.badge('不可用', 'err') + '</div>' +
        '<div class="sm-card-body">' + UI.errorBox(err, '面板集成状态读取失败') +
        '<div class="sm-row" style="margin-top:10px"><button class="sm-btn sm" data-act="refresh">' + UI.icon('refresh', 13) + '重新读取</button>' +
        '<span class="sm-hint">该接口用于确认面板原生「数据库」页能否直接管理本实例。</span></div></div></div>';
    }
    if (!p) {
      return '<div class="sm-card"><div class="sm-card-head">' + UI.icon('plug', 15) + '面板集成<span class="sm-spacer"></span>' + UI.badge('读取中', 'muted') + '</div>' +
        '<div class="sm-card-body"><div class="sm-hint">正在自检 version.pl、启动脚本、my.cnf 与面板凭据…</div></div></div>';
    }
    var checks = Array.isArray(p.checks) ? p.checks : [];
    var bad = checks.filter(function (check) { return check.level && check.level !== 'ok'; });
    var paths = p.paths || {};
    var recognized = !!p.recognized;
    var overallKind = !recognized ? 'err' : (bad.length ? 'warn' : 'ok');
    var overallText = !recognized ? '未接管' : (bad.length ? bad.length + ' 项待修复' : '已接管');
    var vpl = p.version_pl && typeof p.version_pl === 'object' ? (p.version_pl.value || '') : (p.version_pl || '');
    var vplPath = (p.version_pl && typeof p.version_pl === 'object' && p.version_pl.path) || paths.version_pl || '/www/server/mysql/version.pl';
    var initd = p.initd && typeof p.initd === 'object' ? p.initd : { path: paths.initd || '/etc/init.d/mysqld', executable: !!(p.evidence && p.evidence.initd_exists) };
    var cnf = p.cnf && typeof p.cnf === 'object' ? p.cnf : { path: paths.cnf || '/etc/my.cnf', exists: !!(p.evidence && p.evidence.cnf_exists), socket: paths.socket || '', port: paths.port || '' };
    var pdb = p.panel_db && typeof p.panel_db === 'object' ? p.panel_db : { path: paths.panel_db || '/www/server/panel/data/db/panel.db', mysql_root_set: p.panel_mysql_root_set !== false, match: undefined };
    var checkLevel = function (id) {
      for (var i = 0; i < checks.length; i++) if (checks[i].id === id) return checks[i].level || 'ok';
      return null;
    };
    var levelBad = function (level) { return level === 'warn' || level === 'risk' || level === 'err'; };
    var vplOk = !!vpl && !levelBad(checkLevel('version_pl'));
    var initdOk = initd.executable !== false && !levelBad(checkLevel('initd'));
    var cnfOk = cnf.exists !== false && !levelBad(checkLevel('cnf_socket')) && !levelBad(checkLevel('cnf_port'));
    var pdbOk = pdb.mysql_root_set !== false && pdb.match !== false && !levelBad(checkLevel('mysql_root'));
    var instance = overviewInstance();
    var metaRows = [
      ['面板识别', recognized ? '已识别 MySQL ' + esc(p.instance || (instance && instance.v) || '') : '未识别到实例', recognized ? 'ok' : 'err'],
      ['version.pl', esc(vpl || '--') + ' · ' + esc(vplPath), vplOk ? 'ok' : 'warn'],
      ['服务脚本', esc(initd.path || '/etc/init.d/mysqld') + (initd.executable ? '（可执行）' : '（缺失）'), initdOk ? 'ok' : 'warn'],
      ['my.cnf', esc(cnf.path || '/etc/my.cnf') + ' · socket ' + esc(cnf.socket || paths.socket || '--') + ' · port ' + esc(cnf.port || paths.port || '--'), cnfOk ? 'ok' : 'warn'],
      ['面板凭据', 'config.mysql_root ' + (pdb.mysql_root_set ? '已写入' : '未写入') + ' · ' + esc(pdb.path || ''), pdbOk ? 'ok' : 'warn']
    ];
    var metaHTML = '<div class="sm-panel-meta">' + metaRows.map(function (row) {
      return '<div class="sm-panel-meta-row"><span class="sm-panel-meta-k">' + esc(row[0]) + '</span>' +
        '<span class="sm-panel-meta-v">' + row[1] + '</span>' +
        '<span class="sm-badge ' + row[2] + '">' + (row[2] === 'ok' ? '正常' : (row[2] === 'warn' ? '待修复' : '异常')) + '</span></div>';
    }).join('') + '</div>';
    var checkRowHTML = function (check) {
      var level = check.level === 'risk' ? 'err' : (check.level === 'err' ? 'err' : (check.level === 'warn' ? 'warn' : 'ok'));
      var mark = level === 'ok' ? '✓' : (level === 'warn' ? '!' : '✕');
      return '<div class="sm-panel-check ' + level + '">' +
        '<span class="ico">' + mark + '</span>' +
        '<div class="sm-panel-check-main"><div class="sm-panel-check-title">' + esc(check.title || check.id || '') + '</div>' +
        (check.detail ? '<div class="sm-panel-check-detail">' + esc(check.detail) + '</div>' : '') +
        (level !== 'ok' && check.fix ? '<div class="sm-panel-check-fix">修复建议：' + esc(check.fix) + '</div>' : '') +
        '</div></div>';
    };
    var checkListHTML = '';
    if (bad.length) {
      checkListHTML = '<div class="sm-panel-check-list">' + bad.map(checkRowHTML).join('') + '</div>' +
        (checks.length > bad.length ? '<div class="sm-hint" style="margin-top:6px">其余 ' + (checks.length - bad.length) + ' 项自检通过</div>' : '');
    } else if (checks.length) {
      checkListHTML = '<div class="sm-info-box" style="margin-top:10px">' + checks.length + ' 项自检全部通过</div>';
    }
    var scoreHTML = p.score == null ? '' : '<span class="sm-badge ' + (p.score >= 100 ? 'ok' : (p.score >= 80 ? 'warn' : 'err')) + '">自检 ' + esc(p.score) + ' 分</span>';
    return '<div class="sm-card"><div class="sm-card-head">' + UI.icon('plug', 15) + '面板集成' +
      '<span class="sm-card-sub">面板原生「数据库」功能</span><span class="sm-spacer"></span>' + scoreHTML + UI.badge(overallText, overallKind) +
      (overallKind !== 'ok' ? '<button class="sm-btn xs" data-act="panelRepair" title="写入 version.pl、启动脚本与面板凭据">' + UI.icon('wrench', 12) + '一键修复</button>' : '') +
      '</div><div class="sm-card-body">' + metaHTML + checkListHTML +
      (overallKind === 'ok' ? '<div class="sm-info-box" style="margin-top:10px">面板原生「数据库」页已可直接管理本实例：启动、建库、删库都会与本插件同步。</div>' : '') +
      '</div></div>';
  }

  function overviewHealthHTML(health) {
    health = health || { score: 100, level: 'ok', alerts: [] };
    var levelText = { ok: '健康', warn: '需要关注', risk: '存在风险', idle: '未安装' }[health.level] || '正常';
    var levelKind = { ok: 'ok', warn: 'warn', risk: 'err', idle: 'muted' }[health.level] || 'ok';
    var alerts = (health.alerts || []).map(function (alert) {
      var kind = alert.level === 'risk' ? 'risk' : (alert.level === 'warn' ? 'warn' : (alert.level === 'info' ? 'info' : 'ok'));
      var fix = alert.fix == null ? '' : String(alert.fix).trim();
      var fixHtml = '';
      if (fix) {
        if (/^(install|upgrade:[^\s]+|service:[^\s]+|config:[^\s]+)$/.test(fix)) {
          fixHtml = '<div class="sm-alert-actions"><button class="sm-btn xs" data-act="alertFix" data-fix="' + esc(fix) + '">去处理</button></div>';
        } else {
          fixHtml = '<div class="sm-alert-fix">建议：' + esc(fix) + '</div>';
        }
      }
      return '<div class="sm-alert ' + kind + '"><span class="sm-alert-bar"></span><div class="sm-alert-main">' +
        '<div class="sm-alert-title">' + esc(alert.title) + '</div>' +
        '<div class="sm-alert-detail">' + esc(alert.detail || '') + '</div>' + fixHtml + '</div></div>';
    }).join('');
    if (!alerts) alerts = '<div class="sm-alert ok"><span class="sm-alert-bar"></span><div class="sm-alert-main"><div class="sm-alert-title">未发现异常</div><div class="sm-alert-detail">实例服务、配置与面板集成检查均正常。</div></div></div>';
    return '<div class="sm-card"><div class="sm-card-head">' + UI.icon('shield', 15) + '健康检查' +
      '<span class="sm-card-sub">/ 服务、配置、面板集成</span><span class="sm-spacer"></span>' + UI.badge(levelText, levelKind) + '</div>' +
      '<div class="sm-card-body"><div class="sm-health">' +
      '<div class="sm-health-ring"><div id="smHealthRing" class="sm-chart"></div></div>' +
      '<div class="sm-health-side"><div class="sm-health-title"><span class="score">' + (health.score == null ? '--' : health.score) + '</span><span class="sm-muted">/ 100 · ' + levelText + '</span></div>' +
      '<div class="sm-alert-list">' + alerts + '</div></div></div></div></div>';
  }

  function overviewJobsHTML(jobs) {
    var rows = jobs.length ? jobs.map(function (job) {
      return '<div class="sm-installed-row"><div style="min-width:0;flex:1"><div class="sm-ellipsis" style="font-weight:500">' + esc(job.title || job.job_id) + '</div>' +
        '<div class="sm-muted" style="font-size:10.5px">' + fmtTime(job.created_at) + ' · ' + esc(job.ver || '--') + '</div></div>' +
        '<div style="width:90px">' + UI.jobStatus(job.status) + '</div></div>';
    }).join('') : '<div class="sm-muted sm-small">暂无任务</div>';
    return card('最近任务', rows + '<div class="sm-row" style="margin-top:10px"><button class="sm-btn xs" data-act="jobs">打开任务中心</button>' +
      '<span class="sm-hint">安装、备份、恢复等长任务都在这里跟踪</span></div>', '<span class="sm-card-sub">最近 5 条</span>');
  }

  function overviewCollectorHTML(observer) {
    observer = observer || {};
    return card('采集器', '<div class="sm-row" style="margin-bottom:6px">' + (observer.running ? UI.pill('运行中', 'ok') : UI.pill('未运行', 'err')) +
      '<span class="sm-hint">独立进程，与面板解耦</span></div>' +
      UI.kv('进程 PID', String(observer.pid || '--'), true) +
      UI.kv('最近采样', fmtAgo(observer.last_sample)) +
      UI.kv('采样间隔', (observer.interval || '--') + ' 秒') +
      UI.kv('样本数', fmtNum(observer.points)) +
      '<div class="sm-row" style="margin-top:8px"><button class="sm-btn xs" data-act="gotoMonitor">查看监控</button></div>',
      '<span class="sm-card-sub">observer</span>');
  }

  Views.overview = {
    needsVersion: false,
    load: function () {
      return Promise.all([req('get_overview'), req('panel_status')]).then(function (results) {
        var data = need(results[0], '概览数据');
        state.data.overview = data;
        if (results[1].ok) {
          state.data.panel = results[1].data;
          state.data.panelError = null;
        } else {
          state.data.panel = null;
          state.data.panelError = results[1].error;
        }
        syncVersionsFrom(data);
      });
    },
    render: function () {
      var data = state.data.overview || {};
      var info = data.instance || (data.versions || [])[0] || null;
      var health = data.health || { score: 100, level: info ? 'ok' : 'idle', alerts: [] };
      return '<div class="sm-view">' +
        overviewInstanceHTML(info) +
        '<div class="sm-overview-grid">' + panelIntegrationHTML() + overviewHealthHTML(health) + '</div>' +
        '<div class="sm-grid cols-2">' + overviewJobsHTML(data.jobs || []) + overviewCollectorHTML(data.observer || {}) + '</div>' +
        '</div>';
    },
    afterRender: function () {
      var health = (state.data.overview && state.data.overview.health) || {};
      var ring = $('#smHealthRing');
      if (ring && window.SMCharts) {
        var score = Number(health.score == null ? 100 : health.score);
        SMCharts.ring(ring, {
          value: score / 100,
          sub: String(Math.round(score)), label: '健康分',
          colorFor: function (value) {
            if (value < 0.6) return '#d93026';
            if (value < 0.8) return '#d48806';
            return '#20a53a';
          }
        });
      }
    }
  };
  // ---------------------------------------------------------------- 安装（单实例向导 / 实例管理）
  function installData() {
    return state.data.install || {};
  }
  function releaseSeries(seriesId) {
    var list = (installData().releases && installData().releases.series) || [];
    for (var i = 0; i < list.length; i++) if (list[i].series === seriesId) return list[i];
    return null;
  }
  function installedInstance() {
    var list = (installData().versions && installData().versions.length) ? installData().versions : (state.versions || []);
    return list[0] || null;
  }
  function targetPatch() {
    var rel = releaseSeries('8.4');
    return (rel && rel.latest) || '8.4.13';
  }
  function fixedTarget() {
    return {
      series: '8.4', patch: targetPatch(),
      basedir: '/www/server/mysql', datadir: '/www/server/data',
      socket: '/tmp/mysql.sock', port: 3306,
      cnf: '/etc/my.cnf', initd: '/etc/init.d/mysqld'
    };
  }

  function stepperHTML() {
    var inst = state.install;
    var step = 1;
    if (inst.jobId) step = 3;
    else if (inst.check || inst.checking || inst.checkError) step = 2;
    var steps = ['版本与路径', '安装预检', '安装进度'];
    return '<div class="sm-stepper">' + steps.map(function (label, index) {
      var number = index + 1;
      var cls = number < step ? 'done' : (number === step ? 'active' : '');
      return (index ? '<span class="sm-step-sep">›</span>' : '') +
        '<span class="sm-step ' + cls + '"><span class="n">' + number + '</span>' + esc(label) + '</span>';
    }).join('') + '</div>';
  }

  function installTargetCard() {
    var target = fixedTarget();
    var rel = releaseSeries('8.4');
    var patchMeta = null;
    ((rel && rel.patches) || []).forEach(function (patch) { if (patch.patch === target.patch) patchMeta = patch; });
    var supportEnd = (rel && rel.support_end) || '2032-04-30';
    return '<div class="sm-target-card"><div class="sm-target-badge">8.4</div><div class="sm-target-main">' +
      '<div class="sm-target-name">MySQL ' + esc(target.patch) + UI.pill('LTS · 长期支持', 'info') + UI.pill('唯一可选版本线', 'muted') + '</div>' +
      '<div class="sm-target-meta">' + (patchMeta ? esc(patchMeta.date || '') + ' 发布 · 安装包 ' + fmtBytes(patchMeta.size) : '官方二进制安装包') + ' · 支持至 ' + esc(supportEnd) + '</div>' +
      '<div class="sm-target-meta">8.0 / 9.7 / 26.x 不再提供安装入口：插件只管理一个接管面板标准路径的 8.4 LTS 实例。</div>' +
      '</div></div>';
  }

  function installPathsHTML() {
    var target = fixedTarget();
    var items = [
      ['basedir 安装目录', target.basedir],
      ['datadir 数据目录', target.datadir],
      ['socket', target.socket],
      ['端口', String(target.port)],
      ['配置文件', target.cnf],
      ['服务脚本', target.initd]
    ];
    return '<div class="sm-path-grid">' + items.map(function (item) {
      return '<div class="sm-path-item"><span class="k">' + esc(item[0]) + '</span><span class="v" title="' + esc(item[1]) + '">' + esc(item[1]) + '</span></div>';
    }).join('') + '</div>' +
      '<div class="sm-info-box" style="margin-top:10px">这些是面板硬编码的标准路径，安装后插件会接管它们，面板原生「数据库」功能即可直接使用。</div>';
  }

  function preflightHTML() {
    var inst = state.install;
    if (inst.checking) {
      return '<div class="sm-view-skel"><div class="sm-skeleton sm-sk-line" style="width:42%"></div><div class="sm-skeleton sm-sk-line"></div><div class="sm-skeleton sm-sk-line" style="width:72%"></div></div>';
    }
    if (inst.checkError) {
      return UI.errorBox(inst.checkError, '安装预检失败') +
        '<div class="sm-row" style="margin-top:8px"><button class="sm-btn sm" data-act="installCheck">' + UI.icon('refresh', 13) + '重新预检</button></div>';
    }
    var check = inst.check;
    if (!check) return '<div class="sm-hint">正在准备安装预检…</div>';
    var plan = check.plan || {};
    var blockers = (check.blockers || []).map(function (text) {
      return '<li class="bad"><span class="ico">!</span><span>' + esc(text) + '</span></li>';
    }).join('');
    var warnings = (check.warnings || []).map(function (text) {
      return '<li class="warn"><span class="ico">!</span><span>' + esc(text) + '</span></li>';
    }).join('');
    var items = [
      ['端口', plan.port || 3306],
      ['数据目录', plan.datadir || '/www/server/data'],
      ['Socket', plan.socket || '/tmp/mysql.sock'],
      ['配置文件', plan.cnf || '/etc/my.cnf'],
      ['磁盘可用', fmtBytes(plan.disk_free)],
      ['需要空间', fmtBytes(plan.need_bytes || plan.download_size)],
      ['可用内存', fmtBytes((plan.memory || {}).available)],
      ['运行依赖', plan.deps_ok === false ? '缺失' : '已就绪']
    ];
    var itemsHTML = '<div class="sm-plan-grid">' + items.map(function (item) {
      return '<div class="sm-plan-item"><span>' + esc(item[0]) + '</span><b title="' + esc(item[1]) + '">' + esc(item[1]) + '</b></div>';
    }).join('') + '</div>';
    return '<div class="sm-preflight">' +
      (check.ok
        ? '<div class="sm-info-box">预检通过。安装会下载约 ' + fmtBytes(plan.download_size || plan.need_bytes) + '，并接管面板标准路径。</div>'
        : '<div class="sm-error-box">预检未通过，请先处理下列阻塞项。</div>') +
      ((blockers || warnings) ? '<ul class="sm-check-list">' + blockers + warnings + '</ul>' : '') +
      itemsHTML +
      '<div class="sm-row" style="flex-wrap:wrap">' +
      '<button class="sm-btn sm" data-act="installCheck">' + UI.icon('refresh', 13) + '重新预检</button>' +
      '<button class="sm-btn primary sm" data-act="installSubmit"' + (check.ok ? '' : ' disabled') + '>' +
      UI.icon('download', 13) + '开始安装 MySQL ' + esc(check.patch || targetPatch()) + '</button>' +
      '<span class="sm-hint">预检只读，不会修改系统。</span></div></div>';
  }

  function installPasswordHTML() {
    return '<div style="margin-top:14px;max-width:380px"><div class="sm-field"><label>root 初始密码（可选）</label>' +
      '<input class="sm-input" type="password" id="smInstRootPassword" autocomplete="new-password" placeholder="留空则自动生成并写入面板凭据">' +
      '<span class="sm-hint">至少 8 位；留空时由后端生成随机密码，并同步到面板 config.mysql_root。</span></div></div>';
  }

  function installJobsCard() {
    var jobs = installData().jobs || [];
    var rows = jobs.length ? jobs.slice(0, 5).map(function (job) {
      return '<div class="sm-installed-row"><div style="min-width:0;flex:1"><div class="sm-ellipsis" style="font-weight:500">' + esc(job.title || job.job_id) + '</div>' +
        '<div class="sm-muted" style="font-size:10.5px">' + fmtTime(job.created_at) + '</div></div><div>' + UI.jobStatus(job.status) + '</div></div>';
    }).join('') : '<div class="sm-muted sm-small">暂无任务</div>';
    return card('最近任务', rows, '<button class="sm-btn xs ghost" data-act="jobs">任务中心</button>');
  }

  function installWizardHTML() {
    var inst = state.install;
    var html = '<div class="sm-view">';
    html += '<div class="sm-card"><div class="sm-card-body" style="padding:12px 14px"><div id="smInstallStepper">' + stepperHTML() + '</div></div></div>';
    html += '<div class="sm-install-layout"><div class="sm-install-main">';
    html += card('目标版本', installTargetCard(), '<span class="sm-card-sub">仅 8.4 LTS</span>');
    html += card('安装位置（面板标准路径）', installPathsHTML(), '<span class="sm-card-sub">不可修改</span>');
    html += card('安装预检', installPasswordHTML() + '<div class="sm-section-title" style="margin:14px 0 8px">预检结果</div><div id="smPreflight">' + preflightHTML() + '</div>', '<span class="sm-card-sub">只读检查</span>');
    if (inst.jobId) html += '<div class="sm-section-title">安装进度</div><div id="smInstallJob"></div>';
    html += '</div><div class="sm-install-side">';
    html += card('安装后自动接管', '<div class="sm-manage-note">' +
      '· 写入 <span class="sm-mono">/www/server/mysql/version.pl</span>，让面板识别 MySQL 版本<br>' +
      '· 生成 <span class="sm-mono">/etc/init.d/mysqld</span>，面板「服务」可直接启停<br>' +
      '· 同步面板 <span class="sm-mono">config.mysql_root</span>，面板「数据库」页可直接登录<br>' +
      '· 保留 <span class="sm-mono">/etc/my.cnf</span>，面板检测到后不会覆盖</div>');
    html += installJobsCard();
    html += '</div></div></div>';
    return html;
  }

  function installManageHTML() {
    var info = installedInstance() || {};
    var running = isRunning(info);
    var stats = [
      { label: '状态', value: running ? '运行中' : '已停止' },
      { label: '端口', value: String(info.port || 3306) },
      { label: 'Socket', value: info.socket || '/tmp/mysql.sock', mono: true },
      { label: '安装目录', value: info.basedir || '/www/server/mysql', mono: true },
      { label: '数据目录', value: info.datadir || '/www/server/data', mono: true },
      { label: '数据量', value: fmtBytes(info.size) },
      { label: '数据库', value: info.dbs == null ? '--' : String(info.dbs) },
      { label: '运行时长', value: running ? fmtDuration(info.uptime) : '--' }
    ];
    var html = '<div class="sm-view">';
    html += '<div class="sm-card sm-instance-card"><div class="sm-card-body">' +
      '<div class="sm-instance-head">' +
      '<span class="sm-status-orb' + (running ? '' : ' off') + '"></span>' +
      '<div style="min-width:0"><div class="sm-instance-name">MySQL ' + esc(info.patch || info.v || '--') +
      (info.lts ? UI.pill('LTS', 'info') : '') + UI.pill(running ? '运行中' : '已停止', running ? 'ok' : 'muted') + '</div>' +
      '<div class="sm-instance-sub">单实例 · 面板标准路径 · ' + (info.origin === 'source' ? '源码构建' : '官方二进制') + '</div></div>' +
      '<span class="sm-spacer"></span>' +
      '<div class="sm-row" style="flex-wrap:wrap">' +
      (running
        ? '<button class="sm-btn sm" data-act="serviceAction" data-do="restart">' + UI.icon('refresh', 13) + '重启</button>' +
          '<button class="sm-btn sm danger" data-act="serviceAction" data-do="stop">' + UI.icon('stop', 13) + '停止</button>'
        : '<button class="sm-btn sm primary" data-act="serviceAction" data-do="start">' + UI.icon('play', 13) + '启动</button>') +
      '<button class="sm-btn sm ghost" data-act="refresh">' + UI.icon('refresh', 13) + '刷新</button>' +
      '</div></div>' +
      '<div class="sm-instance-stats">' + stats.map(function (stat) {
        return '<div class="sm-instance-stat"><div class="label">' + esc(stat.label) + '</div>' +
          '<div class="value' + (stat.mono ? ' mono' : '') + '" title="' + esc(stat.value) + '">' + esc(stat.value) + '</div></div>';
      }).join('') + '</div></div></div>';
    html += '<div class="sm-install-layout"><div class="sm-install-main">';
    html += card('更换版本 / 卸载',
      '<div class="sm-manage-note">单实例模式下一次只能安装一个 MySQL 版本。更换版本必须先卸载当前实例，再重新进入安装向导；数据目录默认保留。</div>' +
      '<div class="sm-row" style="margin-top:12px;flex-wrap:wrap">' +
      '<button class="sm-btn danger sm" data-act="uninstall" data-ver="' + esc(info.v || '') + '">' + UI.icon('trash', 13) + '卸载当前实例</button>' +
      '<button class="sm-btn sm" data-act="gotoService">' + UI.icon('power', 13) + '服务管理</button>' +
      '<button class="sm-btn sm ghost" data-act="gotoConfig">' + UI.icon('settings', 13) + '修改配置</button>' +
      '</div>' +
      '<div class="sm-hint" style="margin-top:8px">卸载会移除 /www/server/mysql、/etc/my.cnf、/etc/init.d/mysqld 与 version.pl；面板原生「数据库」功能会暂时不可用。</div>',
      '<span class="sm-card-sub">需先卸载</span>');
    html += card('面板接管信息', installPathsHTML(), '<span class="sm-card-sub">面板标准路径</span>');
    html += '</div><div class="sm-install-side">';
    html += installJobsCard();
    html += card('单实例说明', '<div class="sm-manage-note">插件只管理一个实例，固定接管面板标准路径，因此：<br>· 面板「数据库」页可直接管理该实例；<br>· 已安装时需先卸载才能更换版本；<br>· 服务、备份、监控、日志都作用于这一实例。</div>');
    html += '</div></div></div>';
    return html;
  }

  function refreshPreflightBox() {
    var box = $('#smPreflight');
    if (box) {
      box.innerHTML = preflightHTML();
      UI.hydrate(box);
    }
    var stepper = $('#smInstallStepper');
    if (stepper) stepper.innerHTML = stepperHTML();
  }

  function runInstallCheck() {
    var inst = state.install;
    if (installedInstance()) { inst.check = null; inst.checking = false; return; }
    inst.checking = true;
    inst.checkError = null;
    var seq = ++inst.checkSeq;
    refreshPreflightBox();
    api('install_check', { series: '8.4', patch: targetPatch(), method: 'binary' })
      .then(function (data) {
        if (seq !== inst.checkSeq) return;
        inst.checking = false;
        inst.check = data;
        inst.checkError = null;
        refreshPreflightBox();
      })
      .catch(function (error) {
        if (seq !== inst.checkSeq) return;
        inst.checking = false;
        inst.check = null;
        inst.checkError = error.message || String(error);
        refreshPreflightBox();
      });
  }

  Views.install = {
    needsVersion: false,
    load: function () {
      return Promise.all([
        req('versions'),
        req('releases'),
        req('install_methods'),
        req('job_list', {})
      ]).then(function (results) {
        var versionData = results[0].ok ? results[0].data : {};
        var versions = versionData.versions || [];
        var releases = results[1].ok ? results[1].data : { series: [] };
        var methods = results[2].ok ? results[2].data.methods || [] : [];
        var jobs = results[3].ok ? results[3].data.jobs || [] : [];
        state.data.install = { versions: versions, releases: releases, methods: methods, jobs: jobs };
        state.install.patch = targetPatch();
        syncVersionsFrom({ versions: versions, instance: versionData.instance || null, count: versionData.count });
        if (installedInstance()) {
          state.install.check = null;
          state.install.checkError = null;
          state.install.checking = false;
        }
      });
    },
    render: function () {
      if (installedInstance()) return installManageHTML();
      return installWizardHTML();
    },
    afterRender: function () {
      var inst = state.install;
      if (inst.jobId) {
        var box = $('#smInstallJob');
        if (box) {
          mountJobPanel(box, inst.jobId, '安装 MySQL ' + (inst.patch || targetPatch()), function () {
            state.install.jobId = '';
            afterJobDone();
          });
        }
      }
      if (!inst.jobId && !installedInstance() && !inst.check && !inst.checking && !inst.checkError) runInstallCheck();
    },
    onJobDone: function () {
      state.install.jobId = '';
      state.install.check = null;
      state.install.checkError = null;
      loadVersions().catch(function () {}).then(function () {
        if (state.tab === 'install') switchTab('install', { force: true });
      });
    }
  };
  // ---------------------------------------------------------------- 服务
  Views.service = {
    needsVersion: true,
    load: function () {
      var ver = state.current;
      return Promise.all([
        req('service_status', { ver: ver }),
        req('processlist', { ver: ver }),
        req('logs_tail', { ver: ver, kind: 'error', lines: 200 })
      ]).then(function (results) {
        state.data.service = {
          status: need(results[0], '服务状态'),
          processes: results[1].ok ? results[1].data.processes || [] : [],
          processesError: results[1].ok ? null : results[1].error,
          log: results[2].ok ? results[2].data : null,
          logError: results[2].ok ? null : results[2].error
        };
      });
    },
    render: function () {
      var data = state.data.service || {};
      var status = data.status || {};
      var running = !!status.running;
      var processes = data.processes || [];
      var log = data.log || {};
      var html = '<div class="sm-view">';
      html += '<div class="sm-card"><div class="sm-card-body"><div class="sm-service-hero">' +
        '<div class="sm-service-status"><span class="sm-status-orb' + (running ? '' : ' off') + '"></span>' + (running ? '运行中' : '已停止') + '</div>' +
        '<div><div class="sm-strong">MySQL ' + esc(status.full_version || status.v || state.current || '--') + '</div>' +
        '<div class="sm-muted sm-small">' + esc(status.datadir || '--') + '</div></div>' +
        (status.socket_ready ? UI.pill('Socket 就绪', 'ok') : UI.pill('Socket 未就绪', 'warn')) +
        '<div class="sm-service-actions">' +
        (running
          ? '<button class="sm-btn sm" data-act="serviceAction" data-do="restart">' + UI.icon('refresh', 13) + '重启</button>' +
            '<button class="sm-btn sm" data-act="serviceAction" data-do="reload">重载</button>' +
            '<button class="sm-btn sm danger" data-act="serviceAction" data-do="stop">' + UI.icon('stop', 13) + '停止</button>'
          : '<button class="sm-btn sm primary" data-act="serviceAction" data-do="start">' + UI.icon('play', 13) + '启动</button>') +
        '<button class="sm-btn sm ghost" data-act="refresh">' + UI.icon('refresh', 13) + '刷新</button></div></div></div></div>';
      html += '<div class="sm-metric-grid">' +
        metric('PID', running ? status.pid : '--') +
        metric('端口', status.port || '--') +
        metric('连接数', running ? fmtNum(status.connections) : '--') +
        metric('运行线程', running ? fmtNum(status.threads_running) : '--') +
        metric('Uptime', running ? fmtDuration(status.uptime) : '--') +
        metric('Socket', status.socket || '--', true) +
        metric('服务单元', (status.unit && status.unit.name) || '--', true) +
        metric('数据目录', status.datadir || '--', true) +
        '</div>';
      html += '<div class="sm-card"><div class="sm-card-head">进程列表<span class="sm-card-sub">processlist · 共 ' + processes.length + ' 个</span><span class="sm-spacer"></span>' +
        '<button class="sm-btn xs ghost" data-act="refresh">刷新</button></div><div class="sm-card-body flush">';
      if (data.processesError) {
        html += '<div style="padding:12px">' + UI.errorBox(data.processesError, '进程列表加载失败') + '</div>';
      } else if (!processes.length) {
        html += '<div class="sm-table-empty">' + (running ? '当前没有活动连接' : '服务未运行，进程列表为空') + '</div>';
      } else {
        html += '<div class="sm-table-wrap" style="max-height:320px"><table class="sm-table"><thead><tr><th>ID</th><th>用户</th><th>主机</th><th>库</th><th>命令</th><th class="num">时间(s)</th><th>状态</th><th>SQL</th><th></th></tr></thead><tbody>' +
          processes.map(function (proc) {
            return '<tr><td class="mono">' + proc.id + '</td><td>' + esc(proc.user) + '</td><td class="mono">' + esc(proc.host) + '</td><td class="mono">' + esc(proc.db || '--') + '</td>' +
              '<td>' + esc(proc.command) + '</td><td class="num">' + proc.time + '</td><td>' + esc(proc.state || '') + '</td>' +
              '<td><span class="sm-ellipsis mono" title="' + esc(proc.info || '') + '" style="max-width:360px">' + esc(proc.info || '--') + '</span></td>' +
              '<td><button class="sm-btn xs danger" data-act="killProcess" data-id="' + proc.id + '">Kill</button></td></tr>';
          }).join('') + '</tbody></table></div>';
      }
      html += '</div></div>';
      html += '<div class="sm-card"><div class="sm-card-head">错误日志<span class="sm-card-sub mono">' + esc(log.path || (status.log_error || '')) + '</span><span class="sm-spacer"></span>' +
        '<button class="sm-btn xs ghost" data-act="refresh">刷新</button></div><div class="sm-card-body flush">';
      if (data.logError) html += '<div style="padding:12px">' + UI.errorBox(data.logError, '错误日志读取失败') + '</div>';
      else if (!log.lines || !log.lines.length) html += '<div class="sm-table-empty">日志为空或文件不存在</div>';
      else html += '<pre class="sm-log" style="margin:0;max-height:340px;border-radius:0">' + esc(log.lines.join('\n')) + '</pre>';
      html += '</div></div></div>';
      return html;
    }
  };
  function metric(label, value, mono) {
    return '<div class="sm-metric"><div class="label">' + esc(label) + '</div><div class="value' + (mono ? ' small-value' : '') + '" title="' + esc(String(value)) + '">' + esc(String(value)) + '</div></div>';
  }

  // ---------------------------------------------------------------- 数据库
  function databaseData() {
    return state.data.database || {};
  }
  function findDb(name) {
    var list = (databaseData().list && databaseData().list.databases) || [];
    for (var i = 0; i < list.length; i++) if (list[i].name === name) return list[i];
    return null;
  }
  function dbListHTML() {
    var data = databaseData();
    var payload = data.list || { databases: [], total_size: 0 };
    var databases = (payload.databases || []).slice();
    var query = String(state.db.search || '').toLowerCase();
    if (query) databases = databases.filter(function (db) { return db.name.toLowerCase().indexOf(query) >= 0; });
    databases.sort(function (a, b) { return (b.size || 0) - (a.size || 0); });
    var html = '<div class="sm-view">';
    html += '<div class="sm-card"><div class="sm-card-head">数据库<span class="sm-card-sub">' + (payload.databases || []).length + ' 个 · 共 ' + fmtBytes(payload.total_size) + '</span>' +
      '<span class="sm-spacer"></span><button class="sm-btn sm primary" data-act="dbCreate">' + UI.icon('plus', 13) + '新建数据库</button></div>' +
      '<div class="sm-card-body flush"><div class="sm-toolbar" style="padding:10px 12px">' +
      '<div class="sm-search"><input class="sm-input" id="smDbSearch" data-db-search placeholder="搜索数据库名" value="' + esc(state.db.search) + '"></div>' +
      '<span class="sm-muted sm-small">按大小降序 · 系统库仅展示</span><span class="sm-spacer"></span>' +
      '<button class="sm-btn sm ghost" data-act="refresh">' + UI.icon('refresh', 13) + '刷新</button></div>' +
      '<div class="sm-table-wrap" style="max-height:560px">';
    if (!(payload.databases || []).length) {
      html += '<div class="sm-table-empty">该实例还没有业务数据库，点击右上角「新建数据库」创建第一个。</div>';
    } else if (!databases.length) {
      html += '<div class="sm-table-empty">没有匹配「' + esc(state.db.search) + '」的数据库</div>';
    } else {
      html += '<table class="sm-table"><thead><tr><th>数据库</th><th>字符集 / 排序规则</th><th class="num">表数</th><th class="num">行数</th><th class="num">大小</th><th>引擎</th><th>最近更新</th><th>操作</th></tr></thead><tbody>' +
        databases.map(function (db) {
          return '<tr><td><span class="sm-db-name mono">' + esc(db.name) + '</span>' + (db.system ? ' ' + UI.pill('系统', 'muted') : '') + '</td>' +
            '<td class="small">' + esc(db.charset) + '<span class="sm-muted"> / ' + esc(db.collation) + '</span></td>' +
            '<td class="num">' + fmtNum(db.tables) + '</td><td class="num">' + fmtNum(db.rows) + '</td><td class="num">' + fmtBytes(db.size) + '</td>' +
            '<td class="small">' + esc(db.engine || '--') + '</td><td class="small sm-muted">' + fmtTime(db.last_updated) + '</td>' +
            '<td class="sm-db-actions"><div class="sm-row" style="gap:4px">' +
            '<button class="sm-btn xs" data-act="dbDetail" data-db="' + esc(db.name) + '">详情</button>' +
            '<button class="sm-btn xs" data-act="dbQueryJump" data-db="' + esc(db.name) + '">查询</button>' +
            (db.system ? '' : '<button class="sm-btn xs danger" data-act="dbDrop" data-db="' + esc(db.name) + '">删除</button>') +
            '</div></td></tr>';
        }).join('') + '</tbody></table>';
    }
    html += '</div></div></div></div>';
    return html;
  }

  function dbDetailHTML() {
    var detail = state.db.detail;
    if (!detail) {
      return '<div class="sm-view">' + emptyCard({ title: '正在读取数据库详情…', text: '若长时间无响应，请返回列表重试。', actions: '<button class="sm-btn sm" data-act="dbBack">返回列表</button>' }) + '</div>';
    }
    var tables = detail.tables || [];
    var lastOutput = state.db.lastOutput;
    var html = '<div class="sm-view">';
    html += '<div class="sm-row"><button class="sm-btn sm ghost" data-act="dbBack">' + UI.icon('arrowRight', 13) + '返回列表</button>' +
      '<span class="sm-spacer"></span><button class="sm-btn sm" data-act="dbQueryJump" data-db="' + esc(detail.db) + '">' + UI.icon('terminal', 13) + '跳转 SQL 查询</button></div>';
    html += '<div class="sm-card"><div class="sm-card-head">' + UI.icon('database', 15) + esc(detail.db) +
      '<span class="sm-card-sub mono">' + esc(detail.charset) + ' / ' + esc(detail.collation) + '</span><span class="sm-spacer"></span>' +
      UI.pill('共 ' + fmtBytes(detail.total_size), 'muted') + '</div><div class="sm-card-body">' +
      '<div class="sm-db-detail-grid">' +
      '<div class="sm-metric"><div class="label">表数量</div><div class="value">' + tables.length + '</div></div>' +
      '<div class="sm-metric"><div class="label">总行数</div><div class="value">' + fmtNum(tables.reduce(function (s, t) { return s + (t.rows || 0); }, 0)) + '</div></div>' +
      '<div class="sm-metric"><div class="label">数据大小</div><div class="value">' + fmtBytes(tables.reduce(function (s, t) { return s + (t.data_size || 0); }, 0)) + '</div></div>' +
      '<div class="sm-metric"><div class="label">引擎</div><div class="value small-value">' + esc(Object.keys(detail.engines || {}).join(', ') || '--') + '</div></div>' +
      '</div></div></div>';
    if (lastOutput) {
      html += '<div class="sm-info-box"><div class="sm-strong">最近操作：' + esc(lastOutput.action) + ' ' + esc(lastOutput.table) + '</div><div class="sm-mono" style="margin-top:3px">' + esc(lastOutput.output) + '</div></div>';
    }
    html += '<div class="sm-card"><div class="sm-card-head">表列表<span class="sm-card-sub">' + tables.length + ' 张表</span><span class="sm-spacer"></span>' +
      '<span class="sm-hint">truncate 会清空数据，操作前请二次确认</span></div><div class="sm-card-body flush">' +
      '<div class="sm-table-wrap" style="max-height:560px"><table class="sm-table"><thead><tr><th>表名</th><th>引擎</th><th class="num">行数</th><th class="num">大小</th><th>字符集</th><th>更新时间</th><th>备注</th><th>操作</th></tr></thead><tbody>' +
      tables.map(function (table) {
        var actions = ['optimize', 'analyze', 'check', 'truncate'].map(function (action) {
          return '<button class="sm-btn xs' + (action === 'truncate' ? ' danger' : '') + '" data-act="dbTableAction" data-table="' + esc(table.name) + '" data-op="' + action + '">' + action + '</button>';
        }).join('');
        return '<tr><td class="mono">' + esc(table.name) + '</td><td>' + esc(table.engine) + '</td><td class="num">' + fmtNum(table.rows) + '</td><td class="num">' + fmtBytes(table.size) + '</td>' +
          '<td class="small sm-muted">' + esc(table.collation) + '</td><td class="small sm-muted">' + fmtTime(table.updated) + '</td><td class="small">' + esc(table.comment || '--') + '</td>' +
          '<td><div class="sm-row" style="gap:3px;flex-wrap:wrap">' + actions + '</div></td></tr>';
      }).join('') + '</tbody></table></div></div></div></div>';
    return html;
  }

  function sqlResultHTML() {
    var query = state.db.query;
    if (query.error) return UI.errorBox(query.error, 'SQL 执行失败');
    if (!query.result) {
      return UI.empty({
        icon: UI.icon('terminal', 28),
        title: '输入只读 SQL 后执行',
        text: '支持 SELECT / SHOW / EXPLAIN / DESC，结果默认最多返回 200 行；写操作请到「数据库」页或使用命令行。',
        actions: '<button class="sm-btn sm" data-act="dbQuerySample" data-sql="SELECT VERSION();">执行示例 SELECT VERSION()</button>'
      });
    }
    var result = query.result;
    var columns = result.columns || [];
    var rows = result.rows || [];
    return '<div class="sm-sql-meta" style="margin-bottom:8px"><span>返回 <b>' + result.row_count + '</b> 行</span><span>耗时 <b>' + result.elapsed_ms + ' ms</b></span>' +
      (result.truncated ? UI.pill('结果已截断', 'warn') : UI.pill('完整结果', 'ok')) +
      '<span class="sm-mono sm-ellipsis" title="' + esc(result.statement || '') + '" style="max-width:420px">' + esc(result.statement || '') + '</span></div>' +
      '<div class="sm-table-wrap sm-sql-result"><table class="sm-table"><thead><tr>' + columns.map(function (col) { return '<th>' + esc(col) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (row) {
        return '<tr>' + row.map(function (cell) {
          if (cell === null) return '<td class="sm-muted mono">NULL</td>';
          return '<td class="mono">' + esc(cell) + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>';
  }

  function dbQueryHTML() {
    var data = databaseData();
    var dbNames = ((data.list && data.list.databases) || []).filter(function (db) { return !db.system; }).map(function (db) { return db.name; });
    var query = state.db.query;
    var dbOptions = [{ value: '', label: '不指定数据库（使用全限定名）' }].concat(dbNames.map(function (name) { return { value: name, label: name }; }));
    return '<div class="sm-view">' +
      '<div class="sm-row"><button class="sm-btn sm ghost" data-act="dbBack">' + UI.icon('arrowRight', 13) + '返回列表</button><span class="sm-spacer"></span>' +
      '<span class="sm-hint">查询台只允许只读语句，防止误操作。</span></div>' +
      '<div class="sm-sql-layout"><div style="display:flex;flex-direction:column;gap:12px">' +
      card('SQL 查询',
        '<div class="sm-form-grid" style="grid-template-columns:1fr 160px;margin-bottom:8px">' +
        '<div class="sm-field"><label>数据库</label>' + selectHtml(dbOptions, query.db, 'id="smSqlDb"') + '</div>' +
        '<div class="sm-field"><label>最大返回行数</label><input class="sm-input" id="smSqlLimit" inputmode="numeric" placeholder="1-5000" value="' + esc(query.limit) + '"></div>' +
        '</div>' +
        '<div class="sm-field"><label>SQL</label><textarea class="sm-input sm-sql-editor" id="smSqlText" placeholder="SELECT * FROM app_prod.users LIMIT 100;">' + esc(query.sql) + '</textarea></div>' +
        '<div class="sm-row" style="margin-top:8px"><button class="sm-btn primary" data-act="dbQueryRun">' + UI.icon('play', 13) + (query.running ? '执行中…' : '执行') + '</button>' +
        '<button class="sm-btn" data-act="dbQueryClear">清空</button><span class="sm-hint">快捷键 Ctrl + Enter 执行</span></div>',
        '<span class="sm-card-sub">只读</span>') +
      card('查询结果', sqlResultHTML()) +
      '</div>' +
      card('只读查询说明',
        '<div class="sm-sql-help">' +
        '<div class="sm-hint">允许的语句：SELECT / SHOW / EXPLAIN / DESC / DESCRIBE / WITH。检测到 INSERT、UPDATE、DELETE、DROP、ALTER 等关键字会被拒绝。</div>' +
        '<button class="sm-btn sm" data-act="dbQuerySample" data-sql="SELECT VERSION();">SELECT VERSION()</button>' +
        '<button class="sm-btn sm" data-act="dbQuerySample" data-sql="SHOW DATABASES;">SHOW DATABASES</button>' +
        '<button class="sm-btn sm" data-act="dbQuerySample" data-sql="SHOW PROCESSLIST;">SHOW PROCESSLIST</button>' +
        '<button class="sm-btn sm" data-act="dbQuerySample" data-sql="SHOW VARIABLES;">SHOW VARIABLES</button>' +
        '<div class="sm-hint">美化建议：为常用查询保存到「数据库」页的库详情里，便于每次复用。</div></div>') +
      '</div></div>';
  }

  Views.database = {
    needsVersion: true,
    load: function () {
      var ver = state.current;
      return Promise.all([req('db_list', { ver: ver }), req('db_charsets')]).then(function (results) {
        var list = need(results[0], '数据库列表');
        state.data.database = { list: list, charsets: results[1].ok ? results[1].data : { charsets: [], collations: [] } };
        if (state.db.sub === 'detail' && state.db.detail) {
          var db = state.db.detail.db;
          return api('db_detail', { ver: ver, db: db }).then(function (detail) { state.db.detail = detail; });
        }
      });
    },
    render: function () {
      if (state.db.sub === 'detail') return dbDetailHTML();
      if (state.db.sub === 'query') return dbQueryHTML();
      return dbListHTML();
    }
  };
  // ---------------------------------------------------------------- 用户与权限
  function userData() { return state.data.user || {}; }
  function catalog() {
    var data = userData();
    return data.catalog || { privileges: [], presets: [], hosts: [] };
  }
  function authPluginOptions(selected) {
    var plugins = [
      { value: 'caching_sha2_password', label: 'caching_sha2_password（8.4+ 默认）' },
      { value: 'sha256_password', label: 'sha256_password' },
      { value: 'mysql_native_password', label: 'mysql_native_password（已弃用）' }
    ];
    return selectHtml(plugins, selected || 'caching_sha2_password', 'id="smUserPlugin"');
  }
  function passwordStrength(password) {
    var pw = String(password || '');
    var score = 0;
    if (pw.length >= 8) score++;
    if (pw.length >= 12) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/[0-9]/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
    if (!pw) return { score: 0, label: '—', color: 'var(--sm-text-3)', width: 0 };
    var labels = ['太弱', '弱', '一般', '较强', '很强'];
    var colors = ['#d93026', '#d93026', '#d48806', '#20a53a', '#178a2f'];
    return { score: score, label: labels[score], color: colors[score], width: [18, 36, 58, 80, 100][score] };
  }
  function randomPassword() {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*';
    var out = '';
    try {
      var buf = new Uint32Array(20);
      (window.crypto || window.msCrypto).getRandomValues(buf);
      for (var i = 0; i < 20; i++) out += chars.charAt(buf[i] % chars.length);
    } catch (e) {
      for (var j = 0; j < 20; j++) out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }
  function userKey(user, host) { return user + '@' + host; }

  function renderGrantsInto(box, user, host) {
    box.innerHTML = '<div class="sm-skeleton sm-sk-line" style="width:50%"></div><div class="sm-skeleton sm-sk-line"></div>';
    api('user_grants', { ver: state.current, user: user, host: host }).then(function (data) {
      var cat = catalog();
      var privileges = cat.privileges || [];
      var presets = cat.presets || [];
      var global = data.global || [];
      var databases = data.databases;
      if (databases === 'all') databases = [];
      databases = databases || [];
      var html = '<div class="sm-priv-box"><div class="sm-priv-db-head"><b>全局权限</b>' + UI.pill(String(global.length) + ' 项', 'muted') + '</div>' +
        (global.length ? '<div class="sm-priv-list">' + global.map(function (p) { return UI.pill(p, 'info'); }).join('') + '</div>' : '<div class="sm-muted sm-small">无全局权限</div>') + '</div>';
      html += '<div class="sm-section-title" style="margin:4px 0 8px">库级权限</div>';
      if (databases.length) {
        html += databases.map(function (entry) {
          return '<div class="sm-priv-box"><div class="sm-priv-db-head"><b class="mono">' + esc(entry.db) + '</b><span class="sm-spacer"></span>' + UI.pill(String((entry.privs || []).length) + ' 项', 'muted') + '</div>' +
            '<div class="sm-priv-list">' + (entry.privs || []).map(function (p) { return UI.pill(p, 'ok'); }).join('') + '</div></div>';
        }).join('');
      } else {
        html += '<div class="sm-muted sm-small">该用户没有库级权限。</div>';
      }
      var limits = data.resource_limits || {};
      var limitKeys = Object.keys(limits);
      if (limitKeys.length) {
        html += '<div class="sm-section-title" style="margin:12px 0 4px">资源限制</div>' +
          limitKeys.map(function (k) { return UI.kv(k, String(limits[k])); }).join('');
      }
      html += '<div class="sm-section-title" style="margin:12px 0 6px">授权 / 回收</div>' +
        '<div class="sm-form-grid" style="grid-template-columns:1fr 1fr;margin-bottom:8px">' +
        '<div class="sm-field"><label>作用范围</label>' + selectHtml([
          { value: '*', label: '全局（*.*）' }
        ].concat(databases.map(function (d) { return { value: d.db, label: '数据库：' + d.db }; })), '*', 'id="smGrantScope"') + '</div>' +
        '<div class="sm-field"><label>权限预设</label>' + selectHtml([{ value: '', label: '自定义' }].concat(presets.map(function (p) { return { value: p.id, label: p.title + '（' + p.privs.join(', ') + '）' }; })), '', 'id="smGrantPreset"') + '</div>' +
        '</div>' +
        '<div class="sm-priv-list" style="margin-bottom:10px">' + privileges.slice(0, 16).map(function (p, index) {
          return UI.checkbox({ attrs: 'data-grant-priv="' + esc(p.name) + '" id="smGrantPriv' + index + '"', label: '<span class="small">' + esc(p.name) + '</span>' });
        }).join('') + '</div>' +
        '<div class="sm-row"><button class="sm-btn sm primary" data-act="grantPrivs" data-user="' + esc(user) + '" data-host="' + esc(host) + '">授权</button>' +
        '<button class="sm-btn sm danger" data-act="revokePrivs" data-user="' + esc(user) + '" data-host="' + esc(host) + '">回收</button>' +
        '<span class="sm-hint">回收只影响勾选的权限项；库级权限队列为空时会自动移除。</span></div>';
      box.innerHTML = html;
      var preset = box.querySelector('#smGrantPreset');
      if (preset) {
        preset.addEventListener('change', function () {
          var found = null;
          presets.forEach(function (p) { if (p.id === preset.value) found = p; });
          $$('[data-grant-priv]', box).forEach(function (input) {
            input.checked = !!(found && (found.privs.indexOf('ALL PRIVILEGES') >= 0 || found.privs.indexOf(input.getAttribute('data-grant-priv')) >= 0));
          });
        });
      }
    }).catch(function (error) {
      box.innerHTML = UI.errorBox(error.message || String(error), '权限读取失败');
    });
  }

  function openUserGrants(user, host) {
    var dialog = UI.modal({
      title: '权限详情 · ' + userKey(user, host),
      wide: true,
      body: '<div id="smGrantsBody"></div>',
      foot: '<button class="sm-btn" data-close>关闭</button>'
    });
    renderGrantsInto(dialog.q('#smGrantsBody'), user, host);
  }

  function openCreateUser() {
    api('db_list', { ver: state.current }).then(function (dbData) {
      var databases = (dbData.databases || []).filter(function (db) { return !db.system; });
      var cat = catalog();
      var presets = cat.presets || [];
      var dbChecks = databases.length ? databases.map(function (db, index) {
        return UI.checkbox({ attrs: 'data-newuser-db="' + esc(db.name) + '" id="smNewDb' + index + '"', label: '<span class="small mono">' + esc(db.name) + '</span>' });
      }).join('') : '<div class="sm-hint">当前没有业务数据库，可在创建后再授权。</div>';
      var dialog = UI.modal({
        title: '新建数据库用户',
        wide: true,
        body: '<div class="sm-form-grid">' +
          '<div class="sm-field"><label>用户名<span class="req">*</span></label><input class="sm-input sm-mono" id="smNewUser" placeholder="app_user" autocomplete="off"></div>' +
          '<div class="sm-field"><label>主机<span class="req">*</span></label><input class="sm-input sm-mono" id="smNewHost" value="localhost" autocomplete="off"><span class="sm-hint">常用：localhost / 127.0.0.1 / % / 10.0.0.%</span></div>' +
          '<div class="sm-field"><label>密码<span class="req">*</span></label><div class="sm-row"><input class="sm-input" type="password" id="smNewPassword" autocomplete="new-password"><button class="sm-btn sm" data-act="generatePassword" data-target="smNewPassword">生成</button></div>' +
          '<div class="sm-pw-bar"><i id="smNewPwBar"></i></div><div class="sm-pw-meter-label" id="smNewPwLabel">至少 8 位</div></div>' +
          '<div class="sm-field"><label>认证插件</label>' + authPluginOptions('caching_sha2_password') + '<span class="sm-hint">8.4 起 mysql_native_password 默认禁用，老应用升级前需评估。</span></div>' +
          '<div class="sm-field"><label>权限预设</label>' + selectHtml([{ value: '', label: '不授权（稍后手动配置）' }].concat(presets.map(function (p) { return { value: p.id, label: p.title }; })), '', 'id="smNewPreset"') + '</div>' +
          '<div class="sm-field span-2"><label>按库授权</label><div class="sm-check-row" style="display:flex;flex-wrap:wrap;gap:6px 18px">' + dbChecks + '</div></div>' +
          '</div>',
        foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary" id="smNewUserSubmit">创建用户</button>'
      });
      var pw = dialog.q('#smNewPassword');
      var updateMeter = function () {
        var strength = passwordStrength(pw.value);
        var bar = dialog.q('#smNewPwBar');
        var label = dialog.q('#smNewPwLabel');
        if (bar) { bar.style.width = strength.width + '%'; bar.style.background = strength.color; }
        if (label) label.textContent = pw.value ? '密码强度：' + strength.label : '至少 8 位';
      };
      pw.addEventListener('input', updateMeter);
      dialog.q('#smNewUserSubmit').addEventListener('click', function () {
        var user = (dialog.q('#smNewUser').value || '').trim();
        var host = (dialog.q('#smNewHost').value || '').trim() || 'localhost';
        var password = pw.value || '';
        var plugin = dialog.q('#smUserPlugin').value;
        var presetId = dialog.q('#smNewPreset').value;
        var preset = null;
        presets.forEach(function (p) { if (p.id === presetId) preset = p; });
        var grants = [];
        $$('[data-newuser-db]', dialog.mask).forEach(function (input) {
          if (input.checked) grants.push({ db: input.getAttribute('data-newuser-db'), privs: preset ? preset.privs.slice() : ['SELECT'] });
        });
        if (!user) { UI.toast('请填写用户名', 'warn'); return; }
        if (password.length < 8) { UI.toast('密码至少 8 位', 'warn'); return; }
        api('user_create', {
          ver: state.current, user: user, host: host, password: password,
          auth_plugin: plugin, grants: JSON.stringify(grants)
        }).then(function () {
          // 部分后端不会解析 grants 表单字段，这里补发逐库授权；GRANT 幂等，重复也不会出错。
          return Promise.all(grants.map(function (grant) {
            return api('user_grant', {
              ver: state.current, user: user, host: host,
              db: grant.db, privs: JSON.stringify(grant.privs)
            }).then(function () { return { ok: true }; }, function (error) { return { ok: false, error: error.message }; });
          }));
        }).then(function (results) {
          dialog.close();
          var failed = (results || []).filter(function (item) { return !item.ok; });
          if (failed.length) UI.toast('用户已创建，但 ' + failed.length + ' 项授权失败：' + failed[0].error, 'warn');
          else UI.toast('用户 ' + userKey(user, host) + ' 已创建', 'ok');
          state.user.grants = null;
          switchTab('user', { force: true });
        }).catch(function (error) { UI.toast(error.message || '创建失败', 'err'); });
      });
    }).catch(function (error) { UI.toast('读取数据库列表失败：' + (error.message || error), 'err'); });
  }

  function openUserPassword(user, host) {
    var dialog = UI.modal({
      title: '修改密码 · ' + userKey(user, host),
      narrow: true,
      body: '<div class="sm-field"><label>新密码</label><div class="sm-row"><input class="sm-input" type="password" id="smPwdInput" autocomplete="new-password"><button class="sm-btn sm" data-act="generatePassword" data-target="smPwdInput">生成</button></div>' +
        '<div class="sm-pw-bar"><i id="smPwdBar"></i></div><div class="sm-pw-meter-label" id="smPwdLabel">至少 8 位，建议 16 位以上</div></div>' +
        '<div class="sm-warn-box" style="margin-top:10px">修改后使用旧密码的连接不会立即断开，但下次认证会失败。</div>',
      foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary" id="smPwdSubmit">修改密码</button>'
    });
    var pw = dialog.q('#smPwdInput');
    pw.addEventListener('input', function () {
      var strength = passwordStrength(pw.value);
      var bar = dialog.q('#smPwdBar');
      var label = dialog.q('#smPwdLabel');
      if (bar) { bar.style.width = strength.width + '%'; bar.style.background = strength.color; }
      if (label) label.textContent = pw.value ? '密码强度：' + strength.label : '至少 8 位，建议 16 位以上';
    });
    dialog.q('#smPwdSubmit').addEventListener('click', function () {
      var password = pw.value || '';
      if (password.length < 8) { UI.toast('密码至少 8 位', 'warn'); return; }
      api('user_password', { ver: state.current, user: user, host: host, password: password }).then(function () {
        dialog.close();
        UI.toast('密码已修改', 'ok');
      }).catch(function (error) { UI.toast(error.message || '修改失败', 'err'); });
    });
  }

  Views.user = {
    needsVersion: true,
    load: function () {
      return Promise.all([
        req('user_list', { ver: state.current }),
        req('privileges_catalog')
      ]).then(function (results) {
        var users = need(results[0], '用户列表');
        if (!results[1].ok) UI.toast('权限目录加载失败：' + results[1].error, 'warn');
        state.data.user = { list: users, catalog: results[1].ok ? results[1].data : { privileges: [], presets: [], hosts: [] } };
      });
    },
    render: function () {
      var data = userData();
      var payload = data.list || { users: [], count: 0 };
      var users = (payload.users || []).slice();
      var query = String(state.user.search || '').toLowerCase();
      if (query) users = users.filter(function (u) { return (u.user + '@' + u.host).toLowerCase().indexOf(query) >= 0; });
      var html = '<div class="sm-view">';
      html += '<div class="sm-grid cols-4">' +
        '<div class="sm-card"><div class="sm-card-body"><div class="sm-stat-label">用户总数</div><div class="sm-stat">' + (payload.count || 0) + '<span class="unit">个</span></div><div class="sm-stat-sub">含 root 与系统账号</div></div></div>' +
        '<div class="sm-card"><div class="sm-card-body"><div class="sm-stat-label">锁定</div><div class="sm-stat">' + (payload.users || []).filter(function (u) { return u.locked; }).length + '<span class="unit">个</span></div><div class="sm-stat-sub">锁定后无法登录</div></div></div>' +
        '<div class="sm-card"><div class="sm-card-body"><div class="sm-stat-label">root 账号</div><div class="sm-stat">' + (payload.users || []).filter(function (u) { return u.is_root; }).length + '<span class="unit">个</span></div><div class="sm-stat-sub">删除操作永远禁止</div></div></div>' +
        '<div class="sm-card"><div class="sm-card-body"><div class="sm-stat-label">已过期</div><div class="sm-stat">' + (payload.users || []).filter(function (u) { return u.expired; }).length + '<span class="unit">个</span></div><div class="sm-stat-sub">需重置密码或解除过期</div></div></div>' +
        '</div>';
      html += '<div class="sm-card"><div class="sm-card-head">用户<span class="sm-card-sub">' + (payload.count || 0) + ' 个账号</span><span class="sm-spacer"></span>' +
        '<button class="sm-btn sm primary" data-act="userCreate">' + UI.icon('plus', 13) + '新建用户</button></div>' +
        '<div class="sm-card-body flush"><div class="sm-toolbar" style="padding:10px 12px">' +
        '<div class="sm-search"><input class="sm-input" id="smUserSearch" data-user-search placeholder="搜索用户或主机" value="' + esc(state.user.search) + '"></div>' +
        '<span class="sm-muted sm-small">用户格式 user@host</span><span class="sm-spacer"></span>' +
        '<button class="sm-btn sm ghost" data-act="refresh">' + UI.icon('refresh', 13) + '刷新</button></div>' +
        '<div class="sm-table-wrap" style="max-height:560px">';
      if (!(payload.users || []).length) {
        html += '<div class="sm-table-empty">该实例还没有业务用户，点击「新建用户」创建第一个。</div>';
      } else if (!users.length) {
        html += '<div class="sm-table-empty">没有匹配「' + esc(state.user.search) + '」的用户</div>';
      } else {
        html += '<table class="sm-table"><thead><tr><th>用户 / 主机</th><th>认证插件</th><th>状态</th><th>权限</th><th>最近访问</th><th>操作</th></tr></thead><tbody>' +
          users.map(function (u) {
            var stateTags = '';
            if (u.is_root) stateTags += UI.pill('root', 'err');
            if (u.locked) stateTags += UI.pill('锁定', 'warn');
            if (u.expired) stateTags += UI.pill('已过期', 'warn');
            if (!u.has_password) stateTags += UI.pill('空密码', 'err');
            if (!stateTags) stateTags = UI.pill('正常', 'ok');
            var key = userKey(u.user, u.host);
            return '<tr><td><div class="sm-user-main mono">' + esc(u.user) + '</div><div class="sm-user-host">@' + esc(u.host) + '</div></td>' +
              '<td class="small mono">' + esc(u.plugin || '--') + '</td><td><div class="sm-priv-list">' + stateTags + '</div></td>' +
              '<td class="small">全局 ' + (u.global_privs || []).length + ' · 库 ' + (u.db_count || 0) + '</td>' +
              '<td class="small sm-muted">' + (u.last_seen ? fmtAgo(u.last_seen) : '从未登录') + '</td>' +
              '<td><div class="sm-row" style="gap:4px;flex-wrap:wrap">' +
              '<button class="sm-btn xs" data-act="userGrants" data-user="' + esc(u.user) + '" data-host="' + esc(u.host) + '">权限</button>' +
              '<button class="sm-btn xs" data-act="userPassword" data-user="' + esc(u.user) + '" data-host="' + esc(u.host) + '">改密</button>' +
              '<button class="sm-btn xs" data-act="userLock" data-user="' + esc(u.user) + '" data-host="' + esc(u.host) + '" data-locked="' + (u.locked ? '1' : '0') + '">' + (u.locked ? '解锁' : '锁定') + '</button>' +
              (u.is_root ? '' : '<button class="sm-btn xs danger" data-act="userDrop" data-user="' + esc(u.user) + '" data-host="' + esc(u.host) + '">删除</button>') +
              '</div></td></tr>';
          }).join('') + '</tbody></table>';
      }
      html += '</div></div></div></div>';
      return html;
    }
  };

  // ---------------------------------------------------------------- 备份
  function backupData() { return state.data.backup || {}; }
  function backupScopeText(backup) {
    var databases = backup.databases;
    if (!databases || databases === 'all' || (Array.isArray(databases) && (!databases.length || databases.indexOf('*') >= 0))) return '所有库';
    if (Array.isArray(databases)) return databases.join(', ');
    return String(databases);
  }
  function openBackupSchedule() {
    api('backup_schedule', { ver: state.current }).then(function (data) {
      var schedule = data.schedule || {};
      var dialog = UI.modal({
        title: '备份计划',
        body: '<div class="sm-form-grid">' +
          '<div class="sm-field"><label>启用计划</label>' + UI.checkbox({ attrs: 'id="smSchEnabled"', checked: !!schedule.enabled, label: '每天自动备份' }) + '</div>' +
          '<div class="sm-field"><label>cron 表达式</label><input class="sm-input sm-mono" id="smSchCron" value="' + esc(schedule.cron || '30 3 * * *') + '"><span class="sm-inline-msg" id="smSchCronMsg"></span></div>' +
          '<div class="sm-field"><label>保留份数</label><input class="sm-input" inputmode="numeric" id="smSchKeep" value="' + esc(schedule.keep || 7) + '"></div>' +
          '<div class="sm-field"><label>备份类型</label>' + selectHtml([{ value: 'logical', label: '逻辑备份（mysqldump）' }, { value: 'physical', label: '物理备份（xtrabackup）' }], schedule.type || 'logical', 'id="smSchType"') + '</div>' +
          '<div class="sm-field span-2"><label>备份范围</label>' + selectHtml([{ value: 'all', label: '所有数据库' }], 'all', 'id="smSchDatabases"') + '<span class="sm-hint">计划任务固定备份全部业务库；单库备份请使用「立即备份」。</span></div>' +
          '<div class="sm-field span-2"><span class="sm-hint">上次执行：' + (schedule.last_run ? fmtTs(schedule.last_run) : '从未') + ' · 下次执行：' + (schedule.next_run ? fmtTs(schedule.next_run) : '未排期') + '</span></div>' +
          '</div>',
        foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary" id="smSchSave">保存计划</button>'
      });
      dialog.q('#smSchSave').addEventListener('click', function () {
        var payload = {
          ver: state.current,
          enabled: dialog.q('#smSchEnabled').checked ? '1' : '0',
          cron: (dialog.q('#smSchCron').value || '').trim(),
          keep: dialog.q('#smSchKeep').value,
          type: dialog.q('#smSchType').value,
          databases: ''
        };
        api('backup_schedule', payload).then(function (result) {
          if (!result.cron_valid) { UI.toast(result.error || 'cron 表达式不合法', 'err'); return; }
          dialog.close();
          UI.toast('备份计划已保存', 'ok');
        }).catch(function (error) { UI.toast(error.message || '保存失败', 'err'); });
      });
    }).catch(function (error) { UI.toast('读取备份计划失败：' + (error.message || error), 'err'); });
  }

  function openRestore(file) {
    var backup = null;
    ((backupData().list && backupData().list.backups) || []).forEach(function (item) { if (item.file === file) backup = item; });
    var dialog = UI.modal({
      title: '恢复备份',
      body: '<div class="sm-code">' + esc(file) + '</div>' +
        '<div class="sm-warn-box" style="margin-top:10px">恢复会覆盖同名库的数据。若要恢复到新库，请填写目标库名并勾选「先删除目标库」以清空旧库。</div>' +
        '<div class="sm-form-grid" style="margin-top:10px">' +
        '<div class="sm-field"><label>目标库（可选）</label><input class="sm-input sm-mono" id="smRestoreDb" placeholder="留空则恢复到原库名"></div>' +
        '<div class="sm-field"><label>恢复选项</label>' + UI.checkbox({ attrs: 'id="smRestoreDrop"', label: '先删除目标库（不可恢复）' }) + '</div>' +
        '</div>',
      foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary danger" id="smRestoreSubmit">开始恢复</button>'
    });
    void backup;
    dialog.q('#smRestoreSubmit').addEventListener('click', function () {
      var target = (dialog.q('#smRestoreDb').value || '').trim();
      var dropFirst = dialog.q('#smRestoreDrop').checked;
      if (dropFirst && !target) { UI.toast('勾选「先删除目标库」时必须填写目标库名', 'warn'); return; }
      api('backup_restore', { ver: state.current, file: file, target_db: target, drop_first: dropFirst ? '1' : '0' }).then(function (result) {
        dialog.close();
        state.backup.jobId = result.job_id;
        UI.toast('恢复任务已提交', 'ok');
        refreshJobBadge();
        switchTab('backup', { force: true });
      }).catch(function (error) { UI.toast(error.message || '提交失败', 'err'); });
    });
  }

  Views.backup = {
    needsVersion: true,
    load: function () {
      return Promise.all([
        req('backup_list', { ver: state.current }),
        req('backup_policy'),
        req('db_list', { ver: state.current })
      ]).then(function (results) {
        var list = need(results[0], '备份列表');
        var policy = need(results[1], '备份策略');
        state.data.backup = { list: list, policy: policy, dbs: results[2].ok ? results[2].data.databases || [] : [] };
      });
    },
    render: function () {
      var data = backupData();
      var payload = data.list || { backups: [], total_size: 0, dir: '' };
      var policy = data.policy || { defaults: {}, limits: {} };
      var defaults = policy.defaults || {};
      var backups = (payload.backups || []).slice();
      var filter = state.backup.filter || 'all';
      if (filter !== 'all') backups = backups.filter(function (b) { return b.type === filter; });
      var dbs = data.dbs || [];
      var selectedType = state.backup.type || defaults.type || 'logical';
      var html = '<div class="sm-view">';
      html += '<div class="sm-backup-grid"><div style="display:flex;flex-direction:column;gap:12px">';
      html += '<div class="sm-card"><div class="sm-card-head">备份文件<span class="sm-card-sub">' + (payload.backups || []).length + ' 份 · 共 ' + fmtBytes(payload.total_size) + '</span><span class="sm-spacer"></span>' +
        '<button class="sm-btn xs ghost" data-act="backupSchedule">计划设置</button></div>' +
        '<div class="sm-card-body flush"><div class="sm-toolbar" style="padding:10px 12px">' +
        '<div class="sm-chips">' +
        ['all', 'logical', 'physical'].map(function (type) {
          var label = { all: '全部', logical: '逻辑', physical: '物理' }[type];
          return '<button class="sm-chip' + (filter === type ? ' active' : '') + '" data-act="backupFilter" data-type="' + type + '">' + label + '</button>';
        }).join('') + '</div><span class="sm-spacer"></span>' +
        '<span class="sm-hint mono">' + esc(payload.dir || '') + '</span>' +
        '<button class="sm-btn sm ghost" data-act="refresh">' + UI.icon('refresh', 13) + '刷新</button></div>' +
        '<div class="sm-table-wrap" style="max-height:440px">';
      if (!(payload.backups || []).length) {
        html += '<div class="sm-table-empty">还没有备份文件，点击右侧「立即备份」创建第一份。</div>';
      } else if (!backups.length) {
        html += '<div class="sm-table-empty">该类型下没有备份文件</div>';
      } else {
        html += '<table class="sm-table"><thead><tr><th>文件</th><th>类型</th><th>范围</th><th class="num">大小</th><th>时间</th><th>校验</th><th>操作</th></tr></thead><tbody>' +
          backups.map(function (backup) {
            return '<tr><td><div class="mono sm-ellipsis" style="max-width:280px" title="' + esc(backup.file) + '">' + esc(backup.file) + '</div>' +
              '<div class="sm-muted" style="font-size:10.5px">' + esc(backup.note || '') + '</div></td>' +
              '<td class="small">' + UI.pill(backup.type === 'physical' ? '物理' : '逻辑', backup.type === 'physical' ? 'violet' : 'info') + '</td>' +
              '<td class="small">' + esc(backupScopeText(backup)) + '</td>' +
              '<td class="num">' + fmtBytes(backup.size) + '</td><td class="small sm-muted">' + fmtTime(backup.created_at) + '<br>' + backup.age_hours + ' 小时前</td>' +
              '<td>' + (backup.verified ? UI.pill('已验证', 'ok') : UI.pill('未校验', 'warn')) + '</td>' +
              '<td><div class="sm-row" style="gap:4px;flex-wrap:wrap">' +
              '<button class="sm-btn xs" data-act="backupRestore" data-file="' + esc(backup.file) + '">恢复</button>' +
              '<button class="sm-btn xs" data-act="backupVerify" data-file="' + esc(backup.file) + '">校验</button>' +
              '<button class="sm-btn xs danger" data-act="backupDelete" data-file="' + esc(backup.file) + '">删除</button>' +
              '</div></td></tr>';
          }).join('') + '</tbody></table>';
      }
      html += '</div></div></div>';
      if (state.backup.jobId) {
        html += '<div id="smBackupJob"></div>';
      }
      html += '</div><div class="sm-backup-side">';
      html += card('立即备份',
        '<div class="sm-field" style="margin-bottom:10px"><label>备份方式</label><div class="sm-seg">' +
        '<button class="' + (selectedType === 'logical' ? 'active' : '') + '" data-act="backupType" data-type="logical">逻辑备份</button>' +
        '<button class="' + (selectedType === 'physical' ? 'active' : '') + '" data-act="backupType" data-type="physical">物理备份</button></div>' +
        '<span class="sm-hint">逻辑备份可单库恢复；物理备份速度快、要求 InnoDB。</span></div>' +
        '<div class="sm-field" style="margin-bottom:10px"><label>备份范围</label>' +
        UI.checkbox({ attrs: 'id="smBackupAll"', checked: true, label: '所有数据库' }) +
        '<div class="sm-check-row" id="smBackupDbs" style="margin-top:4px;max-height:140px;overflow:auto">' +
        (dbs.filter(function (db) { return !db.system; }).map(function (db) {
          return UI.checkbox({ attrs: 'data-backup-db="' + esc(db.name) + '"', disabled: true, label: '<span class="small mono">' + esc(db.name) + '</span>' });
        }).join('') || '<span class="sm-hint">没有可选业务库</span>') + '</div></div>' +
        '<div class="sm-field" style="margin-bottom:10px"><label>备注</label><input class="sm-input" id="smBackupNote" placeholder="例如：上线前手动备份"></div>' +
        '<div class="sm-row" style="margin-bottom:10px;flex-wrap:wrap">' + UI.checkbox({ attrs: 'id="smBackupCompress"', checked: true, label: '压缩（gzip）' }) +
        UI.checkbox({ attrs: 'id="smBackupLock"', label: '锁表一致性快照' }) + '</div>' +
        '<div class="sm-hint" style="margin-bottom:10px">默认计划：' + esc(defaults.cron || '--') + ' · 保留 ' + esc(defaults.keep || 7) + ' 份 · 自动清理 ' + esc(defaults.retention_days || 30) + ' 天</div>' +
        '<button class="sm-btn primary" style="width:100%" data-act="backupStart">' + UI.icon('backup', 13) + '立即备份</button>',
        '<span class="sm-card-sub">' + fmtBytes((policy.limits || {}).free_bytes) + ' 可用</span>') +
      '</div></div></div>';
      return html;
    },
    afterRender: function () {
      var all = $('#smBackupAll');
      if (all) {
        all.addEventListener('change', function () {
          $$('[data-backup-db]').forEach(function (input) { input.disabled = all.checked; if (all.checked) input.checked = false; });
        });
      }
      if (state.backup.jobId) {
        var box = $('#smBackupJob');
        if (box) {
          mountJobPanel(box, state.backup.jobId, '备份 / 恢复任务', function () {
            state.backup.jobId = '';
            afterJobDone();
          });
        }
      }
    },
    onJobDone: function () {
      state.backup.jobId = '';
      if (state.tab === 'backup') switchTab('backup', { force: true });
    }
  };
  // ---------------------------------------------------------------- 配置
  function configData() { return state.data.config || {}; }
  function pendingId(section, key) { return section + '||' + key; }
  function pendingList() {
    var pending = state.config.pending || {};
    return Object.keys(pending).map(function (key) { return pending[key]; });
  }
  function configChangedCount() {
    return pendingList().filter(function (item) { return item.remove || String(item.value) !== String(item.orig); }).length;
  }
  function kbVars() {
    var data = configData();
    return (data.kb && data.kb.vars) || {};
  }
  function cnfSections() {
    var data = configData();
    var cnf = data.cnf || {};
    var order = (cnf.order || []).slice();
    pendingList().forEach(function (item) {
      if (order.indexOf(item.section) < 0) order.push(item.section);
    });
    return order;
  }
  function ensureConfigOpen() {
    var open = state.config.open || {};
    var data = configData();
    var order = (data.cnf && data.cnf.order) || [];
    if (Object.keys(open).length) return;
    order.forEach(function (section) { open[section] = section === '[mysqld]' || section === '[client]'; });
    state.config.open = open;
  }
  function markCnfChanged(input) {
    var section = input.getAttribute('data-cnf-section');
    var key = input.getAttribute('data-cnf-key');
    var orig = input.getAttribute('data-cnf-orig') || '';
    var id = pendingId(section, key);
    var value = input.value;
    var pending = state.config.pending;
    var existing = pending[id];
    if (String(value) === String(orig) && !(existing && existing.added)) {
      delete pending[id];
    } else {
      pending[id] = {
        section: section, key: key, value: value, orig: orig,
        remove: false, added: !!(existing && existing.added)
      };
    }
    var row = input.closest ? input.closest('.sm-cnf-row') : null;
    if (row) {
      var changed = String(value) !== String(orig);
      row.classList.toggle('changed', changed);
    }
    updateSaveBar();
  }
  function updateSaveBar() {
    var count = configChangedCount();
    var save = $('#smCnfSave');
    if (save) {
      save.disabled = count === 0;
      save.innerHTML = UI.icon('check', 13) + '保存变更' + (count ? '（' + count + '）' : '');
    }
    var reset = $('#smCnfReset');
    if (reset) reset.disabled = count === 0;
    var badge = $('#smCnfChangeBadge');
    if (badge) {
      badge.textContent = count ? count + ' 项未保存' : '无未保存变更';
      badge.className = count ? 'sm-badge warn' : 'sm-badge muted';
    }
  }
  function cnfKbDetail(key, section) {
    var kb = kbVars()[key];
    if (!kb) return '';
    var id = pendingId(section, key);
    return '<div class="sm-kb-detail"><div class="sm-row"><b>' + esc(kb.title || key) + '</b>' +
      UI.pill(kb.type || 'str', 'info') + (kb.tier === 'adv' ? UI.pill('进阶', 'muted') : UI.pill('基础', 'ok')) +
      '<span class="sm-spacer"></span><button class="sm-btn xs ghost" data-act="cnfKb" data-section="' + esc(section) + '" data-key="' + esc(key) + '">收起</button></div>' +
      '<div>' + esc(kb.brief || '') + '</div>' +
      (kb.range ? '<div style="margin-top:3px">取值范围：<b class="mono">' + esc(kb.range) + '</b> · 默认值：<b class="mono">' + esc(kb.default || '--') + '</b></div>' : '') +
      (kb.recommend ? '<div style="margin-top:3px">建议：<b>' + esc(kb.recommend) + '</b></div>' : '') +
      (kb.doc ? '<div style="margin-top:4px"><a class="doc" href="' + esc(kb.doc) + '" target="_blank" rel="noreferrer">官方文档 ↗</a></div>' : '') +
      '</div>';
  }
  function cnfRowHTML(section, row) {
    var id = pendingId(section, row.key);
    var pending = state.config.pending[id];
    var value = pending ? pending.value : row.value;
    var removed = !!(pending && pending.remove);
    var changed = !!(pending && !removed && String(pending.value) !== String(row.value));
    var kb = kbVars()[row.key];
    var open = !!state.config.kbOpen[id];
    var rowClass = 'sm-cnf-row' + (removed ? ' removed' : (changed ? ' changed' : ''));
    var inputId = 'cnf-' + String(section + '-' + row.key).replace(/[^A-Za-z0-9_-]/g, '_');
    return '<div class="' + rowClass + '" data-cnf-row="' + esc(id) + '">' +
      '<div class="sm-cnf-key"><span class="k">' + esc(row.key) + '</span>' +
      (row.line ? '<span class="line">L' + row.line + '</span>' : UI.pill('新增', 'ok')) +
      (kb ? '<button class="sm-kb-btn' + (open ? ' on' : '') + '" data-act="cnfKb" data-section="' + esc(section) + '" data-key="' + esc(row.key) + '" title="查看知识库说明">?</button>' : '') +
      '</div>' +
      '<div class="sm-cnf-val"><input id="' + inputId + '" class="sm-mono" data-cnf-section="' + esc(section) + '" data-cnf-key="' + esc(row.key) + '" data-cnf-orig="' + esc(row.value) + '" value="' + esc(value) + '"' + (removed ? ' disabled' : '') + '></div>' +
      '<div class="row-act">' +
      '<button class="sm-btn xs' + (removed ? '' : ' ghost') + '" data-act="cnfMarkRemove" data-section="' + esc(section) + '" data-key="' + esc(row.key) + '" data-remove="' + (removed ? '0' : '1') + '">' + (removed ? '撤销' : '删除') + '</button></div>' +
      (open && kb ? cnfKbDetail(row.key, section) : '') +
      '</div>';
  }
  function cnfSectionHTML(section) {
    var data = configData();
    var cnf = data.cnf || {};
    var rows = (cnf.sections && cnf.sections[section]) || [];
    var additions = pendingList().filter(function (item) { return item.section === section && item.added; });
    var open = !!state.config.open[section];
    var changed = pendingList().filter(function (item) { return item.section === section && (item.remove || String(item.value) !== String(item.orig)); }).length;
    var body = rows.map(function (row) { return cnfRowHTML(section, row); }).join('');
    body += additions.map(function (item) {
      var row = { key: item.key, value: item.value, line: 0 };
      return cnfRowHTML(section, row);
    }).join('');
    if (!rows.length && !additions.length) body = '<div class="sm-muted sm-small" style="padding:8px 0">该 section 暂无配置项</div>';
    return '<div class="sm-cnf-section' + (open ? ' open' : '') + '"><div class="sm-cnf-head" data-act="cnfToggle" data-section="' + esc(section) + '">' +
      '<span class="chev">▶</span><span class="name">' + esc(section) + '</span><span class="cnt">' + rows.length + ' 项</span>' +
      (changed ? UI.pill(changed + ' 项待保存', 'warn') : '') + '</div>' +
      '<div class="sm-cnf-body">' + body + '</div></div>';
  }
  function configEditorHTML() {
    var data = configData();
    var cnf = data.cnf || {};
    var changed = configChangedCount();
    var html = '<div class="sm-card"><div class="sm-card-head">my.cnf' +
      '<span class="sm-card-sub mono">' + esc(cnf.path || '--') + '</span><span class="sm-spacer"></span>' +
      '<span id="smCnfChangeBadge" class="sm-badge ' + (changed ? 'warn' : 'muted') + '">' + (changed ? changed + ' 项未保存' : '无未保存变更') + '</span></div>' +
      '<div class="sm-card-body" style="padding:10px 12px"><div class="sm-cnf-toolbar">' +
      '<button class="sm-btn sm primary" id="smCnfSave" data-act="cnfSave"' + (changed ? '' : ' disabled') + '>' + UI.icon('check', 13) + '保存变更' + (changed ? '（' + changed + '）' : '') + '</button>' +
      '<button class="sm-btn sm" id="smCnfReset" data-act="cnfReset"' + (changed ? '' : ' disabled') + '>放弃变更</button>' +
      '<button class="sm-btn sm" data-act="cnfAddVar">' + UI.icon('plus', 13) + '新增变量</button>' +
      '<button class="sm-btn sm ghost" data-act="cnfExpandAll">展开 / 折叠全部</button>' +
      '<span class="sm-spacer"></span><span class="sm-hint">修改后需保存，并可能要求重启或重载 MySQL</span></div>' +
      '<div class="sm-hint" style="margin-top:8px">文件大小 ' + fmtBytes(cnf.size) + ' · 最后修改 ' + fmtTs(cnf.mtime) +
      ((cnf.includes || []).length ? ' · include：' + esc(cnf.includes.join(', ')) : '') + '</div></div></div>';
    var sections = cnfSections();
    if (!sections.length) {
      html += emptyCard({
        icon: UI.icon('settings', 28),
        title: '未找到 my.cnf',
        text: '配置页需要读取实例的 my.cnf。请确认实例已安装且数据目录完整，或检查文件权限。',
        actions: '<button class="sm-btn sm" data-act="refresh">重新读取</button>'
      });
      return html;
    }
    html += '<div>' + sections.map(cnfSectionHTML).join('') + '</div>';
    return html;
  }
  function configDiagnoseHTML() {
    var data = configData();
    var diag = data.diagnose || { score: 0, checks: [] };
    var checks = (diag.checks || []).map(function (check) {
      var level = check.level === 'risk' ? 'err' : (check.level === 'warn' ? 'warn' : 'ok');
      var fix = check.fix;
      return '<div class="sm-diag-row"><div class="sm-diag-main"><div class="sm-diag-title">' +
        UI.pill({ ok: '正常', warn: '建议', risk: '风险' }[check.level] || check.level, level) + esc(check.title) + '</div>' +
        '<div class="sm-diag-detail">' + esc(check.detail || '') + '</div>' +
        (fix && fix.key ? '<div class="sm-diag-fix">建议：' + esc(fix.key) + ' = ' + esc(fix.value) + '（' + esc(fix.reason || '') + '）</div>' : '') +
        '</div>' +
        (fix && fix.key ? '<button class="sm-btn xs" data-act="cnfFix" data-key="' + esc(fix.key) + '" data-value="' + esc(fix.value) + '">填入</button>' : '') +
        '</div>';
    }).join('');
    return '<div class="sm-diag-score"><div id="smConfigScore" class="sm-chart"></div><div><div class="sm-row"><span class="sm-stat">' + (diag.score == null ? '--' : diag.score) + '</span><span class="sm-muted">/ 100 配置健康分</span></div>' +
      '<div class="sm-hint">评分综合缓冲池、连接数、日志、刷盘与临时表等参数。</div></div></div>' +
      '<div class="sm-diag-list" style="margin-top:10px">' + (checks || '<div class="sm-muted sm-small">暂无检查项</div>') + '</div>';
  }
  function configProfilesHTML() {
    var data = configData();
    var profiles = data.profiles || [];
    if (!profiles.length) return '<div class="sm-muted sm-small">没有可用预设</div>';
    return '<div class="sm-profile-grid">' + profiles.map(function (profile) {
      var items = Object.keys(profile.items || {}).slice(0, 5).map(function (key) {
        return UI.pill(key + '=' + profile.items[key], 'muted');
      }).join('');
      return '<div class="sm-profile-card"><div class="title">' + esc(profile.title) + '</div>' +
        '<div class="desc">' + esc(profile.desc || '') + '</div>' +
        '<div class="meta"><span>' + (profile.cpu || '--') + ' 核</span><span>' + (profile.mem_gb || '--') + ' GB 内存</span></div>' +
        '<div class="sm-profile-items">' + items + '</div>' +
        '<div class="sm-row" style="margin-top:6px"><button class="sm-btn xs primary" data-act="cnfApplyProfile" data-profile="' + esc(profile.id) + '">应用预设</button></div></div>';
    }).join('') + '</div>';
  }
  function configSnapshotsHTML() {
    var data = configData();
    var snapshots = data.snapshots || [];
    if (!snapshots.length) return '<div class="sm-muted sm-small">尚无快照。保存配置或应用预设时会自动创建快照。</div>';
    return snapshots.map(function (snapshot) {
      return '<div class="sm-snap-row"><div style="min-width:0;flex:1"><div class="mono sm-small">' + esc(snapshot.id) + '</div>' +
        '<div class="sm-muted" style="font-size:10.5px">' + fmtTs(snapshot.created_at) + ' · ' + fmtBytes(snapshot.size) + '</div>' +
        '<div class="sm-small sm-muted">' + esc(snapshot.note || '') + '</div></div>' +
        '<button class="sm-btn xs" data-act="cnfRestore" data-id="' + esc(snapshot.id) + '">回滚</button></div>';
    }).join('');
  }
  function configRuntimeHTML() {
    var runtime = state.config.runtime;
    if (!runtime) {
      return '<div class="sm-muted sm-small">运行时变量来自 SHOW GLOBAL VARIABLES，读取后可用 SET GLOBAL 临时修改（重启失效）。</div>' +
        '<div class="sm-row" style="margin-top:8px"><button class="sm-btn sm" data-act="runtimeLoad">' + UI.icon('refresh', 13) + '加载运行时变量</button></div>';
    }
    var query = String(state.config.runtimeQuery || '').toLowerCase();
    var vars = runtime.vars || {};
    var keys = Object.keys(vars).filter(function (key) { return !query || key.toLowerCase().indexOf(query) >= 0; });
    return '<div class="sm-search" style="margin-bottom:8px;width:100%"><input class="sm-input" id="smRuntimeSearch" data-runtime-search style="width:100%" placeholder="搜索变量名" value="' + esc(state.config.runtimeQuery) + '"></div>' +
      '<div class="sm-table-wrap sm-runtime-grid"><table class="sm-table"><thead><tr><th>变量</th><th>值</th><th></th></tr></thead><tbody>' +
      keys.map(function (key) {
        return '<tr><td class="mono">' + esc(key) + '</td><td class="mono"><span class="sm-ellipsis" style="max-width:160px" title="' + esc(vars[key]) + '">' + esc(vars[key]) + '</span></td>' +
          '<td><button class="sm-btn xs" data-act="runtimeEdit" data-key="' + esc(key) + '">修改</button></td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<div class="sm-row" style="margin-top:8px"><span class="sm-hint">共 ' + keys.length + ' 个变量</span><span class="sm-spacer"></span><button class="sm-btn xs ghost" data-act="runtimeLoad">重新加载</button></div>';
  }

  Views.config = {
    needsVersion: true,
    load: function () {
      var ver = state.current;
      return Promise.all([
        req('cnf_get', { ver: ver }),
        req('cnf_kb'),
        req('cnf_profiles'),
        req('cnf_diagnose', { ver: ver }),
        req('cnf_snapshots', { ver: ver })
      ]).then(function (results) {
        var cnf = need(results[0], 'my.cnf');
        state.data.config = {
          cnf: cnf,
          kb: results[1].ok ? results[1].data : { vars: {} },
          profiles: results[2].ok ? results[2].data.profiles || [] : [],
          diagnose: results[3].ok ? results[3].data : { score: 0, checks: [] },
          snapshots: results[4].ok ? results[4].data.snapshots || [] : []
        };
        ensureConfigOpen();
      });
    },
    render: function () {
      var html = '<div class="sm-view"><div class="sm-config-layout"><div style="display:flex;flex-direction:column;gap:12px">' + configEditorHTML() + '</div>' +
        '<div class="sm-config-side">' +
        card('配置体检', configDiagnoseHTML(), '<span class="sm-card-sub">' + ((configData().diagnose || {}).checks || []).length + ' 项检查</span>') +
        card('预设档', configProfilesHTML(), '<span class="sm-card-sub">一键套用</span>') +
        card('配置快照', configSnapshotsHTML(), '<button class="sm-btn xs ghost" data-act="refresh">刷新</button>') +
        card('运行时变量', configRuntimeHTML(), '<span class="sm-card-sub">临时生效</span>') +
        '</div></div></div>';
      return html;
    },
    afterRender: function () {
      var diag = configData().diagnose || {};
      var ring = $('#smConfigScore');
      if (ring && window.SMCharts) {
        SMCharts.ring(ring, {
          value: Number(diag.score || 0) / 100,
          sub: String(diag.score == null ? '--' : diag.score),
          label: '配置分',
          colorFor: function (value) {
            if (value < 0.6) return '#d93026';
            if (value < 0.8) return '#d48806';
            return '#20a53a';
          }
        });
      }
    }
  };
  // ---------------------------------------------------------------- 监控
  function monitorData() { return state.data.monitor || {}; }
  function monitorSnapshot() { return (state.monitor && state.monitor.snapshot) || (monitorData().snapshot) || {}; }
  function pointLabels(points, range) {
    return (points || []).map(function (point) {
      var d = new Date(Number(point.ts) * 1000);
      var p = function (n) { return (n < 10 ? '0' : '') + n; };
      if (range === '24h') return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
      return p(d.getHours()) + ':' + p(d.getMinutes());
    });
  }
  function latestOf(points, key) {
    if (!points || !points.length) return 0;
    var value = points[points.length - 1][key];
    return value == null ? 0 : value;
  }
  var INNODB_LABELS = {
    hit_rate: '缓冲池命中率', read_requests: '读请求次数', disk_reads: '磁盘读次数',
    pages_total: '缓冲池总页数', pages_free: '空闲页数', used_ratio: '缓冲池使用率',
    size: '缓冲池大小', dirty_pages: '脏页数', data_reads: '数据读次数',
    data_writes: '数据写次数', data_read_bytes: '数据读字节', data_written_bytes: '数据写字节',
    log_written_bytes: '日志写字节', log_waits: '日志等待次数', row_lock_waits: '行锁等待次数',
    row_lock_time_ms: '行锁等待时间', deadlocks: '死锁次数', current_row_locks: '当前行锁等待',
    rows_read: '读取行数', rows_inserted: '插入行数', rows_updated: '更新行数',
    rows_deleted: '删除行数', queries_inside_innodb: '内部查询数'
  };
  function innodbLabel(key) {
    return INNODB_LABELS[key] || String(key).replace(/_/g, ' ');
  }
  function innodbValue(key, value) {
    if (value == null || value === '') return '--';
    if (key === 'hit_rate' || key === 'used_ratio') return Number(value).toFixed(2) + '%';
    if (key === 'size' || /_bytes$/.test(key)) return fmtBytes(value);
    if (/_time_ms$/.test(key)) return fmtNum(value) + ' ms';
    if (typeof value === 'number') return fmtNum(value);
    return esc(String(value));
  }
  function yesFlag(value) {
    if (value === true) return true;
    if (value === false || value == null) return false;
    return /^(yes|on|1|true)$/i.test(String(value).trim());
  }
  function replicationHTML() {
    var repl = state.monitor.repl;
    if (!repl) return '<div class="sm-muted sm-small">正在读取主从复制状态…</div>';
    if (!repl.configured) {
      return UI.empty({ title: '未配置主从复制', text: '该实例以单机模式运行。如需读写分离或高可用，可在配置页开启 log_bin 与 server-id 后配置从库。' });
    }
    var rows = (repl.replicas || []).map(function (replica) {
      var ioOk = yesFlag(replica.io_running);
      var sqlOk = yesFlag(replica.sql_running);
      var host = replica.host || replica.source_host || replica.channel || '--';
      var port = replica.port || replica.source_port || 3306;
      var delay = replica.delay_seconds != null ? replica.delay_seconds
        : (replica.seconds_behind != null ? replica.seconds_behind : 0);
      var note = replica.last_heartbeat ? '心跳 ' + fmtAgo(replica.last_heartbeat) : (replica.gtid ? 'GTID ' + replica.gtid.slice(0, 40) : '');
      return '<div class="sm-repl-row"><div style="min-width:0;flex:1"><div class="mono sm-strong">' + esc(host) + ':' + esc(port) + '</div>' +
        '<div class="sm-muted sm-small">延迟 ' + (delay == null ? '--' : esc(delay)) + ' 秒' + (note ? ' · ' + esc(note) : '') + '</div>' +
        (replica.last_error ? '<div class="sm-inline-msg err">' + esc(replica.last_error) + '</div>' : '') + '</div>' +
        '<div class="sm-priv-list">' + UI.pill('IO ' + (ioOk ? 'OK' : '停止'), ioOk ? 'ok' : 'err') +
        UI.pill('SQL ' + (sqlOk ? 'OK' : '停止'), sqlOk ? 'ok' : 'err') +
        UI.pill(ioOk && sqlOk ? '同步正常' : '异常', ioOk && sqlOk ? 'ok' : 'warn') + '</div></div>';
    }).join('');
    var masterFile = repl.master ? (repl.master.file || '') : '';
    var masterPos = repl.master ? (repl.master.pos || '') : '';
    var masterHtml = masterFile ? '<div class="sm-row" style="margin-bottom:4px"><span class="sm-hint">主库 binlog：</span><span class="mono sm-small">' + esc(masterFile) + ' @ ' + esc(masterPos) + '</span></div>' : '';
    return masterHtml + (rows || '<div class="sm-muted sm-small">没有从库</div>');
  }
  function monitorDiagnoseHTML() {
    var diag = state.monitor.diagnose;
    if (!diag) return '<div class="sm-muted sm-small">正在读取诊断结果…</div>';
    var checks = (diag.checks || []).map(function (check) {
      var kind = check.level === 'risk' ? 'err' : (check.level === 'warn' ? 'warn' : 'ok');
      return '<div class="sm-diag-row"><div class="sm-diag-main"><div class="sm-diag-title">' +
        UI.pill({ ok: '正常', warn: '建议', risk: '风险' }[check.level] || check.level, kind) + esc(check.title) + '</div>' +
        '<div class="sm-diag-detail">' + esc(check.detail || '') + '</div>' +
        (check.fix ? '<div class="sm-diag-fix">建议：' + esc(check.fix) + '</div>' : '') + '</div></div>';
    }).join('');
    return '<div class="sm-row" style="margin-bottom:8px"><span class="sm-stat">' + (diag.score == null ? '--' : diag.score) + '</span><span class="sm-muted">/ 100 数据源完整性</span><span class="sm-spacer"></span><button class="sm-btn xs ghost" data-act="monitorDiagnose">重新诊断</button></div>' +
      '<div class="sm-diag-list">' + checks + '</div>';
  }
  function monitorChartCard(title, id, valueHtml, sub, extra) {
    return '<div class="sm-card sm-chart-card' + (extra ? ' ' + extra : '') + '"><div class="chart-head"><span class="chart-title">' + esc(title) + '</span>' + (valueHtml || '') +
      (sub ? '<span class="chart-sub">' + esc(sub) + '</span>' : '') + '</div><div id="' + id + '" class="sm-chart"></div></div>';
  }

  Views.monitor = {
    needsVersion: true,
    load: function () {
      var ver = state.current;
      var range = state.monitor.range || '1h';
      return Promise.all([
        req('monitor_snapshot', { ver: ver, range: range }),
        req('monitor_status'),
        req('monitor_innodb', { ver: ver })
      ]).then(function (results) {
        state.data.monitor = {
          snapshot: need(results[0], '监控数据'),
          status: results[1].ok ? results[1].data : { observer: {}, enabled: false },
          innodb: results[2].ok ? results[2].data : { sections: {}, raw_excerpt: '' }
        };
        state.monitor.snapshot = state.data.monitor.snapshot;
      });
    },
    render: function () {
      var snapshot = monitorSnapshot();
      var points = snapshot.points || [];
      var summary = snapshot.summary || {};
      var latest = snapshot.latest || {};
      var status = monitorData().status || {};
      var observer = status.observer || {};
      var collectorEnabled = status.enabled != null ? !!status.enabled : (observer.enabled !== false);
      var innodb = monitorData().innodb || { sections: {}, raw_excerpt: '' };
      var hit = latestOf(points, 'hit_rate');
      var inMb = function (value) { return Math.round((Number(value) || 0) / 1048576 * 10) / 10; };
      var html = '<div class="sm-view">';
      html += '<div class="sm-range-bar"><div class="sm-seg">' + ['5m', '1h', '6h', '24h'].map(function (range) {
        return '<button class="' + (state.monitor.range === range ? 'active' : '') + '" data-act="monitorRange" data-range="' + range + '">' + range + '</button>';
      }).join('') + '</div>' +
        (observer.running ? UI.pill('采集器运行中', 'ok') : UI.pill('采集器未运行', 'err')) +
        '<span class="sm-muted sm-small">采样间隔 ' + (observer.interval || '--') + 's · 保留 ' + (observer.retention_days || '--') + ' 天 · 样本 ' + (observer.points || 0) + ' 个</span>' +
        '<span class="sm-spacer"></span>' +
        '<button class="sm-btn sm ghost" data-act="monitorToggle">' + (collectorEnabled ? '暂停采集' : '启用采集') + '</button>' +
        '<button class="sm-btn sm ghost" data-act="refresh">' + UI.icon('refresh', 13) + '刷新</button></div>';
      if (!snapshot.points || !snapshot.points.length) {
        html += emptyCard({
          icon: UI.icon('chart', 28),
          title: '暂无监控数据',
          text: '采集器可能尚未运行或采样数据已过期。启动采集器并保持运行，几秒后刷新即可看到曲线。',
          actions: '<button class="sm-btn sm primary" data-act="monitorToggle">启动采集器</button>'
        });
        return html + '</div>';
      }
      html += '<div class="sm-grid cols-4">' +
        '<div class="sm-card"><div class="sm-card-body"><div class="sm-stat-label">平均 QPS</div><div class="sm-stat">' + fmtNum(summary.qps_avg) + '</div><div class="sm-stat-sub">峰值 ' + fmtNum(summary.qps_max) + '</div></div></div>' +
        '<div class="sm-card"><div class="sm-card-body"><div class="sm-stat-label">最大连接数</div><div class="sm-stat">' + fmtNum(summary.conns_max) + '</div><div class="sm-stat-sub">当前 ' + fmtNum(latest.conns) + '</div></div></div>' +
        '<div class="sm-card"><div class="sm-card-body"><div class="sm-stat-label">慢查询（区间）</div><div class="sm-stat">' + fmtNum(summary.slow_total) + '</div><div class="sm-stat-sub">当前采样点 ' + fmtNum(latest.slow) + ' 次</div></div></div>' +
        '<div class="sm-card"><div class="sm-card-body"><div class="sm-stat-label">缓冲池命中率</div><div class="sm-stat">' + fmtPct(hit) + '</div><div class="sm-stat-sub">数据源：' + esc((snapshot.sources || {}).server ? 'server + observer' : 'observer') + '</div></div></div>' +
        '</div>';
      html += '<div class="sm-mon-grid">' +
        monitorChartCard('QPS / TPS', 'smChartQps', '<span class="chart-value">' + fmtNum(latest.qps) + '</span>', '当前 QPS') +
        monitorChartCard('连接数 / 运行线程', 'smChartConns', '<span class="chart-value">' + fmtNum(latest.conns) + '</span>', '当前连接') +
        monitorChartCard('慢查询', 'smChartSlow', '<span class="chart-value">' + fmtNum(summary.slow_total) + '</span>', '区间累计') +
        monitorChartCard('InnoDB 缓冲池命中率', 'smChartHit', '<span class="chart-value">' + fmtPct(hit) + '</span>', '目标 ≥ 99%') +
        monitorChartCard('网络流量', 'smChartNet', '<span class="chart-value">' + inMb(latest.bps_in) + ' / ' + inMb(latest.bps_out) + '</span>', 'MB/s · 入 / 出', 'sm-net-chart') +
        '</div>';
      html += '<div class="sm-grid cols-2">';
      var sections = innodb.sections || {};
      var blocks = Object.keys(sections).map(function (key) {
        var title = { buffer_pool: '缓冲池', io: 'IO', locks: '锁', rows: '行操作' }[key] || key;
        var kvs = Object.keys(sections[key] || {}).map(function (name) { return UI.kv(innodbLabel(name), innodbValue(name, sections[key][name])); }).join('');
        return '<div class="sm-innodb-block"><h4>' + esc(title) + '</h4>' + kvs + '</div>';
      }).join('');
      html += card('InnoDB 状态摘要', '<div class="sm-innodb-grid">' + (blocks || '<div class="sm-muted sm-small">无 InnoDB 数据</div>') + '</div>' +
        (innodb.raw_excerpt ? '<details style="margin-top:10px"><summary class="sm-hint" style="cursor:pointer">查看 SHOW ENGINE INNODB STATUS 原始输出</summary><pre class="sm-log" style="max-height:240px;margin-top:6px">' + esc(innodb.raw_excerpt) + '</pre></details>' : ''),
        '<span class="sm-card-sub">实时快照</span>');
      html += card('主从复制', '<div id="smReplBody">' + replicationHTML() + '</div>', '<button class="sm-btn xs ghost" data-act="monitorReplication">刷新</button>');
      html += '</div>';
      html += card('数据源完整性诊断', '<div id="smMonDiagBody">' + monitorDiagnoseHTML() + '</div>', '<button class="sm-btn xs ghost" data-act="monitorDiagnose">重新诊断</button>');
      html += '<div class="sm-hint">数据来源：采集器每 ' + (observer.interval || '--') + ' 秒写入本地时序库，同时对齐 MySQL 全局状态变量；区间切换只改变聚合窗口。</div>';
      html += '</div>';
      return html;
    },
    afterRender: function () {
      var snapshot = monitorSnapshot();
      var points = snapshot.points || [];
      var labels = pointLabels(points, state.monitor.range);
      if (!points.length || !window.SMCharts) return;
      var charts = {};
      var qps = $('#smChartQps');
      if (qps) {
        charts.qps = SMCharts.line(qps, {
          labels: labels, height: 140,
          series: [
            { name: 'QPS', values: points.map(function (p) { return p.qps; }), color: '#20a53a' },
            { name: 'TPS', values: points.map(function (p) { return p.tps; }), color: '#2f7de1' }
          ],
          area: false, legend: true, yFormat: function (v) { return fmtNum(v); }
        });
      }
      var conns = $('#smChartConns');
      if (conns) {
        charts.conns = SMCharts.line(conns, {
          labels: labels, height: 140,
          series: [
            { name: '连接数', values: points.map(function (p) { return p.conns; }), color: '#2f7de1' },
            { name: '运行线程', values: points.map(function (p) { return p.threads_running; }), color: '#d48806' }
          ],
          area: false, legend: true
        });
      }
      var slow = $('#smChartSlow');
      if (slow) {
        charts.slow = SMCharts.bars(slow, {
          height: 140, name: '慢查询',
          items: points.map(function (p, index) {
            return { label: labels[index], value: p.slow || 0, color: (p.slow || 0) > 0 ? '#d93026' : '#20a53a' };
          })
        });
      }
      var hit = $('#smChartHit');
      if (hit) {
        charts.hit = SMCharts.line(hit, {
          labels: labels, height: 140, yMin: 90, yMax: 100,
          series: [{ name: '命中率', values: points.map(function (p) { var h = Number(p.hit_rate) || 0; return h > 0 && h <= 1 ? h * 100 : h; }), color: '#7c3aed' }],
          yFormat: function (v) { return Number(v).toFixed(0) + '%'; },
          valueFormat: function (v) { return Number(v).toFixed(2) + '%'; }
        });
      }
      var net = $('#smChartNet');
      if (net) {
        charts.net = SMCharts.line(net, {
          labels: labels, height: 130,
          series: [
            { name: '入站', values: points.map(function (p) { return Math.round((p.bps_in || 0) / 1048576 * 10) / 10; }), color: '#20a53a' },
            { name: '出站', values: points.map(function (p) { return Math.round((p.bps_out || 0) / 1048576 * 10) / 10; }), color: '#2f7de1' }
          ],
          legend: true, yFormat: function (v) { return Number(v).toFixed(1) + ' MB/s'; },
          valueFormat: function (v) { return Number(v).toFixed(1) + ' MB/s'; }
        });
      }
      state.monitor.charts = charts;
      loadReplication();
      loadMonitorDiagnose();
    }
  };

  function loadReplication() {
    if (state.monitor.repl) {
      var body = $('#smReplBody');
      if (body) body.innerHTML = replicationHTML();
      return;
    }
    api('monitor_replication', { ver: state.current }).then(function (data) {
      state.monitor.repl = data;
      var body = $('#smReplBody');
      if (body) body.innerHTML = replicationHTML();
    }).catch(function () {
      state.monitor.repl = { configured: false, replicas: [] };
      var body = $('#smReplBody');
      if (body) body.innerHTML = replicationHTML();
    });
  }
  function loadMonitorDiagnose() {
    if (state.monitor.diagnose) {
      var body = $('#smMonDiagBody');
      if (body) body.innerHTML = monitorDiagnoseHTML();
      return;
    }
    api('monitor_diagnose', { ver: state.current }).then(function (data) {
      state.monitor.diagnose = data;
      var body = $('#smMonDiagBody');
      if (body) body.innerHTML = monitorDiagnoseHTML();
    }).catch(function () {
      state.monitor.diagnose = { score: 0, checks: [] };
      var body = $('#smMonDiagBody');
      if (body) body.innerHTML = monitorDiagnoseHTML();
    });
  }

  // ---------------------------------------------------------------- 日志
  function logData() { return state.data.log || {}; }
  function logKindLabel(kind) {
    return { error: '错误日志', slow: '慢查询日志', general: '通用日志', binlog: 'binlog 文件' }[kind] || kind;
  }
  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function logLinesHTML(lines, query) {
    var keyword = String(query || '').trim();
    var pattern = keyword ? new RegExp(escapeRegExp(keyword), 'gi') : null;
    return (lines || []).map(function (line, index) {
      var escaped = esc(line);
      if (pattern) escaped = escaped.replace(pattern, function (match) { return '<mark class="sm-hl">' + match + '</mark>'; });
      var cls = 'sm-log-line';
      if (/\[ERROR\]|ERROR|error number/.test(line)) cls += ' sm-log-err';
      else if (/\[Warning\]|Warning/.test(line)) cls += ' sm-log-warn';
      return '<span class="' + cls + '"><span class="sm-log-index">' + (index + 1) + '</span>' + escaped + '</span>';
    }).join('\n');
  }
  function logFilesHTML() {
    var files = (logData().files || []).filter(function (file) { return file.kind !== 'binlog'; });
    var groups = {};
    files.forEach(function (file) {
      groups[file.kind] = groups[file.kind] || [];
      groups[file.kind].push(file);
    });
    var order = ['error', 'slow', 'general'];
    var html = order.filter(function (kind) { return groups[kind]; }).map(function (kind) {
      return '<div class="sm-section-title" style="margin:4px 0 2px">' + esc(logKindLabel(kind)) + '</div>' +
        groups[kind].map(function (file) {
          var active = state.log.kind === kind && (!state.log.file || state.log.file === file.path);
          return '<button class="sm-log-file' + (active ? ' active' : '') + '" data-act="logKind" data-kind="' + esc(kind) + '" data-path="' + esc(file.path) + '">' +
            '<span class="kind">' + esc(file.path.split('/').pop()) + (file.exists ? '' : ' ' + UI.pill('不存在', 'muted')) + '</span>' +
            '<span class="path">' + esc(file.path) + '</span>' +
            '<span class="meta">' + (file.exists ? fmtBytes(file.size) + ' · ' + fmtAgo(file.mtime) : '文件不存在') + '</span></button>';
        }).join('');
    }).join('');
    html += binlogListHTML();
    return html || '<div class="sm-muted sm-small">没有可用的日志文件</div>';
  }

  // 侧栏 binlog 列表：只显示文件名 + 大小（后端 binlogs[] 为 {name,size}），点击查看 mysqlbinlog 命令
  function binlogListHTML() {
    var binlogs = logData().binlogs || [];
    if (!binlogs.length) return '';
    var dir = logData().dir || '/www/server/data';
    return '<div class="sm-section-title" style="margin:10px 0 2px">二进制日志（binlog）</div><div class="sm-binlog-list">' +
      binlogs.map(function (binlog) {
        var name = binlog.name || String(binlog.path || '').split('/').pop();
        var path = binlog.path || (dir.replace(/\/$/, '') + '/' + name);
        return '<button class="sm-binlog-row" data-act="binlogInfo" data-name="' + esc(name) + '" data-path="' + esc(path) + '" title="' + esc(path) + '">' +
          '<span class="sm-binlog-name">' + esc(name) + '</span>' +
          '<span class="sm-binlog-meta">' + fmtBytes(binlog.size) + '</span></button>';
      }).join('') + '</div>' +
      '<div class="sm-binlog-hint">binlog 是二进制格式，请使用 <span class="sm-mono">mysqlbinlog</span> 查看。</div>';
  }

  function openBinlogInfo(path, name) {
    var dir = logData().dir || '/www/server/data';
    var file = name || String(path || '').split('/').pop();
    var full = path || (dir.replace(/\/$/, '') + '/' + file);
    var command = 'mysqlbinlog ' + full + ' | less';
    var dialog = UI.modal({
      title: 'binlog · ' + file,
      body: UI.kv('文件', esc(file), true) +
        UI.kv('路径', esc(full), true) +
        '<div class="sm-info-box" style="margin-top:10px">binlog 记录所有数据变更（ROW 格式），用于时间点恢复与主从复制。请使用 mysqlbinlog 解析查看。</div>' +
        '<div class="sm-section-title" style="margin:12px 0 6px">查看命令</div>' +
        '<pre class="sm-code" id="smBinlogCmd">' + esc(command) + '</pre>',
      foot: '<button class="sm-btn" data-close>关闭</button><button class="sm-btn primary" id="smBinlogCopy">' + UI.icon('copy', 13) + '复制命令</button>'
    });
    dialog.q('#smBinlogCopy').addEventListener('click', function () { copyText(command); });
  }
  function logToolbarHTML() {
    var lines = [100, 200, 500, 1000].map(function (count) {
      return { value: String(count), label: count + ' 行' };
    });
    return '<div class="sm-log-toolbar">' +
      '<span class="sm-strong">' + esc(logKindLabel(state.log.kind)) + '</span>' +
      selectHtml(lines, String(state.log.lines), 'id="smLogLines"') +
      UI.checkbox({ attrs: 'id="smLogAuto"', checked: !!state.log.autoScroll, label: '<span class="small">自动滚动到底部</span>' }) +
      '<div class="sm-search"><input class="sm-input" id="smLogQuery" data-log-query placeholder="高亮关键词" value="' + esc(state.log.query) + '"></div>' +
      '<span class="sm-spacer"></span>' +
      '<button class="sm-btn sm ghost" data-act="logRefresh">' + UI.icon('refresh', 13) + '刷新</button></div>';
  }
  function logBodyHTML() {
    var tail = logData().tail;
    if (!tail) return '<div class="sm-table-empty">正在读取日志…</div>';
    var lines = tail.lines || [];
    if (!lines.length) {
      var kind = state.log.kind;
      if (kind === 'general') {
        return '<div class="sm-empty"><div class="sm-empty-title">通用日志未开启</div><div class="sm-empty-text">在「配置」页把 general_log 设为 ON，并重启 MySQL 后即可在此查看。</div></div>';
      }
      if (kind === 'slow') {
        return '<div class="sm-empty"><div class="sm-empty-title">慢查询日志为空或未开启</div><div class="sm-empty-text">在「配置」页开启 slow_query_log=1 并设置 long_query_time，执行慢 SQL 后日志会出现在这里。</div></div>';
      }
      if (kind === 'binlog') {
        return '<div class="sm-empty"><div class="sm-empty-title">没有 binlog 文件</div><div class="sm-empty-text">确认 log_bin 已开启且服务已启动。</div></div>';
      }
      return '<div class="sm-empty"><div class="sm-empty-title">日志为空</div><div class="sm-empty-text">该文件当前没有内容。</div></div>';
    }
    return '<pre class="sm-log sm-log-view" id="smLogBody">' + logLinesHTML(lines, state.log.query) + '</pre>';
  }
  function renderLogBody() {
    var body = $('#smLogBody');
    if (!body) {
      var container = $('#smLogContainer');
      if (container) container.innerHTML = logBodyHTML();
      body = $('#smLogBody');
    } else {
      var tail = logData().tail || {};
      body.innerHTML = logLinesHTML(tail.lines || [], state.log.query);
    }
    if (body && state.log.autoScroll) body.scrollTop = body.scrollHeight;
  }

  Views.log = {
    needsVersion: true,
    load: function () {
      var ver = state.current;
      return Promise.all([
        req('logs_files', { ver: ver }),
        req('logs_tail', { ver: ver, kind: state.log.kind, lines: state.log.lines })
      ]).then(function (results) {
        var files = need(results[0], '日志文件列表');
        var binlogs = files.binlogs || [];
        if (!binlogs.length) {
          // 兼容旧后端：files[] 里 kind=binlog 的条目
          binlogs = (files.files || []).filter(function (file) { return file.kind === 'binlog'; }).map(function (file) {
            return { name: String(file.path || '').split('/').pop(), size: file.size, path: file.path };
          });
        }
        state.data.log = {
          files: files.files || [],
          binlogs: binlogs,
          dir: files.dir || '',
          tail: results[1].ok ? results[1].data : { lines: [], path: '' },
          tailError: results[1].ok ? null : results[1].error
        };
        if (state.data.log.tail && state.data.log.tail.path && state.log.kind === 'binlog') {
          state.log.file = state.data.log.tail.path;
        }
      });
    },
    render: function () {
      var tail = logData().tail || {};
      var html = '<div class="sm-view"><div class="sm-log-layout">';
      html += '<div class="sm-card"><div class="sm-card-head">日志文件<span class="sm-spacer"></span><span class="sm-card-sub mono">' + esc(logData().dir || '') + '</span></div>' +
        '<div class="sm-card-body flush"><div class="sm-log-files">' + logFilesHTML() + '</div></div></div>';
      html += '<div class="sm-card"><div class="sm-card-head">' + esc(logKindLabel(state.log.kind)) +
        '<span class="sm-card-sub mono">' + esc(tail.path || '') + '</span><span class="sm-spacer"></span>' +
        (tail.truncated ? UI.pill('仅显示尾部', 'warn') : '') + '</div>' +
        logToolbarHTML() + '<div class="sm-card-body flush" id="smLogContainer" style="padding:0">' +
        (logData().tailError ? '<div style="padding:12px">' + UI.errorBox(logData().tailError, '日志读取失败') + '</div>' : logBodyHTML()) + '</div></div>';
      html += '</div></div>';
      return html;
    },
    afterRender: function () {
      var body = $('#smLogBody');
      if (body && state.log.autoScroll) body.scrollTop = body.scrollHeight;
    }
  };
  // ---------------------------------------------------------------- 交互动作
  function busy(button, text) {
    if (!button || button.disabled) return false;
    button.setAttribute('data-label', button.innerHTML);
    button.disabled = true;
    button.classList.add('is-busy');
    if (text) button.textContent = text;
    return true;
  }
  function idle(button) {
    if (!button) return;
    button.disabled = false;
    button.classList.remove('is-busy');
    if (button.getAttribute('data-label')) button.innerHTML = button.getAttribute('data-label');
  }
  function toastError(error) {
    UI.toast(error && error.message ? error.message : String(error), 'err');
  }
  function reloadCurrent() {
    switchTab(state.tab, { force: true });
  }
  function reloadVersionsAndTab() {
    loadVersions().catch(function () {}).then(function () { reloadCurrent(); });
  }

  function openUninstall(ver) {
    api('uninstall_check', { ver: ver }).then(function (check) {
      if (!check.ok) {
        var blockers = (check.blockers || []).map(function (text) { return '<li>' + esc(text) + '</li>'; }).join('');
        var warnings = (check.warnings || []).map(function (text) { return '<li>' + esc(text) + '</li>'; }).join('');
        UI.modal({
          title: '无法卸载 MySQL ' + ver,
          body: '<div class="sm-error-box"><div class="title">存在阻塞项</div><ul style="margin:6px 0 0 18px;padding:0">' + blockers + '</ul></div>' +
            (warnings ? '<div class="sm-warn-box" style="margin-top:10px"><ul style="margin:0 0 0 18px;padding:0">' + warnings + '</ul></div>' : ''),
          foot: '<button class="sm-btn" data-close>知道了</button>'
        });
        return;
      }
      var artifacts = (check.artifacts || []).map(function (item) {
        return UI.kv(item.path, fmtBytes(item.size), true);
      }).join('');
      var protect = (check.protect || []).map(function (item) {
        return UI.kv(item.name, fmtBytes(item.size));
      }).join('');
      var warningsHtml = (check.warnings || []).map(function (text) { return '<div class="sm-hint">· ' + esc(text) + '</div>'; }).join('');
      var dialog = UI.modal({
        title: '卸载 MySQL ' + ver,
        body: '<div class="sm-info-box">' + warningsHtml + '</div>' +
          '<div class="sm-section-title" style="margin:12px 0 4px">将删除</div>' + artifacts +
          '<div class="sm-section-title" style="margin:12px 0 4px">默认保留</div>' + protect +
          '<div style="margin-top:10px">' + UI.checkbox({ attrs: 'id="smUninstallDrop"', label: '同时删除数据目录（不可恢复）' }) + '</div>' +
          '<div class="sm-field" style="margin-top:10px"><label>输入 ' + esc(ver) + ' 确认卸载</label><input class="sm-input sm-mono" id="smUninstallConfirm" placeholder="' + esc(ver) + '"></div>',
        foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary danger" id="smUninstallDo">停用并卸载</button>'
      });
      dialog.q('#smUninstallDo').addEventListener('click', function () {
        var confirm = (dialog.q('#smUninstallConfirm').value || '').trim();
        var dropData = dialog.q('#smUninstallDrop').checked;
        if (confirm !== ver) { UI.toast('请输入版本号 ' + ver + ' 确认卸载', 'warn'); return; }
        api('uninstall_version', { ver: ver, confirm: '1', drop_data: dropData ? '1' : '0' }).then(function (result) {
          dialog.close();
          UI.toast('已卸载 MySQL ' + ver + '（清理 ' + ((result.removed || []).length) + ' 项）', 'ok');
          state.install.check = null;
          loadVersions().then(function () { reloadCurrent(); }).catch(function () { reloadCurrent(); });
        }).catch(function (error) { UI.toast(error.message || '卸载失败', 'err'); });
      });
    }).catch(function (error) { UI.toast(error.message || '卸载预检失败', 'err'); });
  }

  function submitInstall() {
    var inst = state.install;
    var check = inst.check;
    if (!check || !check.ok) { UI.toast('请先通过安装预检', 'warn'); return; }
    var plan = check.plan || {};
    var target = fixedTarget();
    var passwordEl = $('#smInstRootPassword');
    var password = passwordEl ? passwordEl.value : '';
    var rows = [
      ['版本', 'MySQL ' + (check.patch || target.patch) + '（8.4 LTS）'],
      ['安装方式', '官方二进制'],
      ['端口', String(plan.port || target.port)],
      ['安装目录', plan.basedir || target.basedir],
      ['数据目录', plan.datadir || target.datadir],
      ['root 密码', password ? '已填写' : '自动生成并写入面板凭据']
    ].map(function (row) {
      return '<div class="sm-kv"><span class="sm-kv-k">' + esc(row[0]) + '</span><span class="sm-kv-v mono">' + esc(row[1]) + '</span></div>';
    }).join('');
    UI.confirm({
      title: '确认安装 MySQL ' + (check.patch || target.patch),
      html: rows,
      note: '安装会下载约 ' + fmtBytes(plan.download_size || plan.need_bytes) + '，并接管面板标准路径（basedir、my.cnf、启动脚本、version.pl 与面板凭据）。安装期间面板原生「数据库」功能暂不可用。',
      okText: '开始安装'
    }).then(function (ok) {
      if (!ok) return;
      api('install_start', {
        series: '8.4', patch: check.patch || target.patch, method: 'binary',
        port: plan.port || target.port,
        datadir: plan.datadir || target.datadir,
        basedir: plan.basedir || target.basedir,
        root_password: password
      }).then(function (result) {
        inst.jobId = result.job_id;
        inst.check = null;
        UI.toast('安装任务已提交', 'ok');
        refreshJobBadge();
        switchTab('install', { force: true });
      }).catch(toastError);
    });
  }

  function openCreateDb() {
    var data = databaseData();
    var charsets = (data.charsets && data.charsets.charsets) || [];
    var collations = (data.charsets && data.charsets.collations) || [];
    var charsetOptions = charsets.map(function (item) { return { value: item.name, label: item.name + '（maxlen ' + item.maxlen + '）' }; });
    if (!charsetOptions.length) charsetOptions = [{ value: 'utf8mb4', label: 'utf8mb4' }];
    var dialog = UI.modal({
      title: '新建数据库',
      body: '<div class="sm-form-grid">' +
        '<div class="sm-field span-2"><label>数据库名<span class="req">*</span></label><input class="sm-input sm-mono" id="smNewDbName" placeholder="app_prod" autocomplete="off"><span class="sm-hint">只能包含字母、数字与下划线，长度 1~64。</span></div>' +
        '<div class="sm-field"><label>字符集</label>' + selectHtml(charsetOptions, 'utf8mb4', 'id="smNewDbCharset"') + '</div>' +
        '<div class="sm-field"><label>排序规则</label>' + selectHtml([{ value: '', label: '请选择字符集' }], '', 'id="smNewDbCollation"') + '</div>' +
        '</div>',
      foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary" id="smNewDbSubmit">创建数据库</button>'
    });
    var charsetSelect = dialog.q('#smNewDbCharset');
    var collationSelect = dialog.q('#smNewDbCollation');
    var fillCollations = function () {
      var charset = charsetSelect.value;
      var list = collations.filter(function (item) { return item.charset === charset; });
      if (!list.length) list = [{ name: charset + '_general_ci', charset: charset, is_default: true }];
      UI.setSelectOptions(collationSelect, list.map(function (item) {
        return { value: item.name, label: item.name + (item.is_default ? '（默认）' : '') };
      }), ((list.filter(function (item) { return item.is_default; })[0] || list[0] || {}).name) || '');
    };
    charsetSelect.addEventListener('change', fillCollations);
    fillCollations();
    dialog.q('#smNewDbSubmit').addEventListener('click', function () {
      var name = (dialog.q('#smNewDbName').value || '').trim();
      if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) { UI.toast('库名只能包含字母、数字和下划线', 'warn'); return; }
      api('db_create', {
        ver: state.current, name: name,
        charset: charsetSelect.value, collation: collationSelect.value
      }).then(function () {
        dialog.close();
        UI.toast('数据库 ' + name + ' 已创建', 'ok');
        reloadVersionsAndTab();
      }).catch(toastError);
    });
  }

  function openDropDb(name) {
    UI.confirm({
      title: '删除数据库 ' + name,
      html: '将执行 <span class="mono">DROP DATABASE `' + esc(name) + '`</span>，库内所有表与数据都会被删除，且无法撤销。',
      note: '请确认已有可用备份。删除前建议先创建一次手动备份。',
      danger: true,
      okText: '永久删除',
      input: { label: '输入库名 ' + name + ' 确认', placeholder: name, expect: name, required: true }
    }).then(function (value) {
      if (!value) return;
      api('db_drop', { ver: state.current, name: name, confirm: value }).then(function () {
        UI.toast('数据库 ' + name + ' 已删除', 'ok');
        state.db.sub = 'list';
        reloadVersionsAndTab();
      }).catch(toastError);
    });
  }

  function runSqlQuery() {
    var textarea = $('#smSqlText');
    var dbSelect = $('#smSqlDb');
    var limitInput = $('#smSqlLimit');
    var sql = textarea ? textarea.value : state.db.query.sql;
    var db = dbSelect ? dbSelect.value : state.db.query.db;
    var limit = limitInput ? Number(limitInput.value) || 200 : state.db.query.limit;
    state.db.query.sql = sql;
    state.db.query.db = db;
    state.db.query.limit = limit;
    if (!sql.trim()) { UI.toast('请输入 SQL', 'warn'); return; }
    if (!/^(SELECT|SHOW|EXPLAIN|DESC|DESCRIBE|WITH)\b/i.test(sql.trim())) {
      UI.toast('查询台只允许只读语句（SELECT / SHOW / EXPLAIN / DESC / WITH）', 'err');
      return;
    }
    state.db.query.running = true;
    state.db.query.error = null;
    renderTab();
    api('sql_query', { ver: state.current, sql: sql, db: db, limit: limit }).then(function (result) {
      state.db.query.result = result;
      state.db.query.error = null;
      state.db.query.running = false;
      renderTab();
    }).catch(function (error) {
      state.db.query.result = null;
      state.db.query.error = error.message || String(error);
      state.db.query.running = false;
      renderTab();
    });
  }

  function openTableAction(table, action) {
    var detail = state.db.detail || {};
    var isDanger = action === 'truncate';
    var dialog = UI.confirm({
      title: '表操作 · ' + action,
      html: '对 <span class="mono">' + esc(detail.db) + '.' + esc(table) + '</span> 执行 <b>' + action + '</b>。' +
        (isDanger ? '<div class="sm-warn-box" style="margin-top:10px">TRUNCATE 会立即清空该表全部数据，且不能回滚。</div>' : ''),
      danger: isDanger,
      okText: isDanger ? '清空表' : '执行',
      input: isDanger ? { label: '输入表名 ' + table + ' 确认', placeholder: table, expect: table, required: true } : null
    });
    dialog.then(function (value) {
      if (value === null || value === false) return;
      api('table_action', { ver: state.current, db: detail.db, table: table, action: action, confirm: isDanger ? table : '' }).then(function (result) {
        state.db.lastOutput = { action: action, table: table, output: result.output || '' };
        UI.toast(action + ' 完成', 'ok');
        api('db_detail', { ver: state.current, db: detail.db }).then(function (fresh) {
          state.db.detail = fresh;
          renderTab();
        }).catch(function () { renderTab(); });
      }).catch(toastError);
    });
  }
  // ---------------------------------------------------------------- 配置动作
  function openSaveDiff() {
    var changes = pendingList().filter(function (item) {
      return item.remove || String(item.value) !== String(item.orig) || item.added;
    });
    if (!changes.length) { UI.toast('没有需要保存的变更', 'warn'); return; }
    var rows = changes.map(function (item) {
      var kind = item.remove ? '删除' : (item.added ? '新增' : '修改');
      var oldValue = item.remove || item.added ? '--' : item.orig;
      var newValue = item.remove ? '--' : item.value;
      return '<tr><td class="mono">' + esc(item.section) + '</td><td class="mono">' + esc(item.key) + '</td>' +
        '<td class="old mono">' + esc(oldValue) + '</td><td class="new mono">' + esc(newValue) + '</td><td>' + UI.pill(kind, item.remove ? 'err' : 'ok') + '</td></tr>';
    }).join('');
    var dialog = UI.modal({
      title: '保存 my.cnf（' + changes.length + ' 项变更）',
      wide: true,
      body: '<div class="sm-info-box">保存前会自动创建快照，可在「配置快照」中回滚。标记为「重启」的参数需要重启 MySQL 才生效。</div>' +
        '<div class="sm-table-wrap" style="margin-top:10px;max-height:320px"><table class="sm-table sm-diff-table"><thead><tr><th>Section</th><th>参数</th><th>旧值</th><th>新值</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
        '<div class="sm-field" style="margin-top:12px"><label>变更说明（写入快照备注）</label><input class="sm-input" id="smCnfNote" placeholder="例如：按体检建议调整缓冲池与慢查询"></div>',
      foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary" id="smCnfSaveOk">确认保存</button>'
    });
    dialog.q('#smCnfSaveOk').addEventListener('click', function () {
      var note = (dialog.q('#smCnfNote').value || '').trim();
      var payload = changes.map(function (item) {
        return { section: item.section, key: item.key, value: item.value, remove: !!item.remove };
      });
      api('cnf_save', { ver: state.current, changes: JSON.stringify(payload), note: note }).then(function (result) {
        dialog.close();
        state.config.pending = {};
        var saveErrors = result.errors || [];
        if (saveErrors.length) UI.toast('部分变更未保存：' + saveErrors.slice(0, 3).join('；'), 'warn');
        UI.toast('my.cnf 已保存，快照 ' + ((result.snapshot || {}).id || ''), 'ok');
        var restart = result.restart_required || [];
        var reload = result.reload_required || [];
        if (restart.length) UI.toast('需要重启才能生效：' + restart.join(', '), 'warn');
        else if (reload.length) UI.toast('需要重载才能生效：' + reload.join(', '), 'warn');
        switchTab('config', { force: true });
        reloadVersionsAndTab();
      }).catch(toastError);
    });
  }

  function openAddVariable() {
    var data = configData();
    var cnf = data.cnf || {};
    var sections = cnfSections();
    if (!sections.length) sections = ['[mysqld]'];
    var kb = kbVars();
    var kbKeys = Object.keys(kb).sort();
    var kbOptions = [{ value: '', label: '— 手动输入参数名 —' }].concat(kbKeys.map(function (key) {
      return { value: key, label: key + '（' + (kb[key].title || '') + '）' };
    }));
    var sectionOptions = sections.map(function (section) { return { value: section, label: section }; });
    var dialog = UI.modal({
      title: '新增配置变量',
      body: '<div class="sm-form-grid">' +
        '<div class="sm-field span-2"><label>从知识库选择（可选）</label>' + selectHtml(kbOptions, '', 'id="smCnfKbPick"') + '<div class="sm-hint" id="smCnfKbHint">选择后自动填入参数名与默认值，可继续修改。</div></div>' +
        '<div class="sm-field"><label>Section</label>' + selectHtml(sectionOptions, '[mysqld]', 'id="smCnfNewSection"') + '</div>' +
        '<div class="sm-field"><label>参数名</label><input class="sm-input sm-mono" id="smCnfNewKey" placeholder="innodb_buffer_pool_size"></div>' +
        '<div class="sm-field span-2"><label>值</label><input class="sm-input sm-mono" id="smCnfNewValue" placeholder="12G"></div>' +
        '</div>',
      foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary" id="smCnfAddOk">加入待保存</button>'
    });
    var keyInput = dialog.q('#smCnfNewKey');
    var valueInput = dialog.q('#smCnfNewValue');
    dialog.q('#smCnfKbPick').addEventListener('change', function (event) {
      var key = event.target.value;
      if (!key) return;
      keyInput.value = key;
      valueInput.value = kb[key].default || '';
      var hint = dialog.q('#smCnfKbHint');
      if (hint) hint.textContent = (kb[key].brief || '') + (kb[key].recommend ? ' 建议：' + kb[key].recommend : '');
    });
    dialog.q('#smCnfAddOk').addEventListener('click', function () {
      var section = dialog.q('#smCnfNewSection').value;
      var key = (keyInput.value || '').trim();
      var value = valueInput.value;
      if (!/^[A-Za-z0-9_.-]+$/.test(key)) { UI.toast('参数名只能包含字母、数字、下划线和点', 'warn'); return; }
      var rows = ((configData().cnf || {}).sections) || {};
      var exists = false;
      if (rows && rows[section]) rows[section].forEach(function (row) { if (row.key === key) exists = true; });
      if (exists) { UI.toast('该 section 已存在参数 ' + key + '，请直接编辑原行', 'warn'); return; }
      var id = pendingId(section, key);
      state.config.pending[id] = { section: section, key: key, value: value, orig: '', remove: false, added: true };
      state.config.open[section] = true;
      dialog.close();
      UI.toast('已加入待保存：' + key + ' = ' + value, 'ok');
      renderTab();
    });
  }

  function applyDiagnoseFix(key, value) {
    var cnf = configData().cnf || {};
    var sections = cnf.sections || {};
    var foundSection = null;
    Object.keys(sections).forEach(function (section) {
      (sections[section] || []).forEach(function (row) {
        if (row.key === key) foundSection = section;
      });
    });
    var section = foundSection || '[mysqld]';
    var id = pendingId(section, key);
    var existing = state.config.pending[id];
    state.config.pending[id] = {
      section: section, key: key, value: value,
      orig: existing ? existing.orig : (foundSection ? findByKey(sections, section, key) : ''),
      remove: false,
      added: !foundSection
    };
    state.config.open[section] = true;
    UI.toast('已填入待保存：' + key + ' = ' + value, 'ok');
    renderTab();
  }
  function findByKey(sections, section, key) {
    var rows = sections[section] || [];
    for (var i = 0; i < rows.length; i++) if (rows[i].key === key) return rows[i].value;
    return '';
  }

  function applyProfile(profileId) {
    var data = configData();
    var profile = null;
    (data.profiles || []).forEach(function (item) { if (item.id === profileId) profile = item; });
    if (!profile) { UI.toast('预设不存在', 'err'); return; }
    var items = Object.keys(profile.items || {}).map(function (key) {
      return UI.kv(key, esc(profile.items[key]), true);
    }).join('');
    UI.confirm({
      title: '应用预设：' + profile.title,
      html: '<div class="sm-hint">' + esc(profile.desc || '') + '</div><div style="margin-top:10px">' + items + '</div>',
      note: '应用后会自动创建 my.cnf 快照；部分参数需要重启 MySQL 才能生效。',
      okText: '应用预设'
    }).then(function (ok) {
      if (!ok) return;
      api('cnf_apply_profile', { ver: state.current, profile: profileId }).then(function (result) {
        UI.toast('预设已应用（' + ((result.applied || []).length) + ' 项）', 'ok');
        state.config.pending = {};
        reloadVersionsAndTab();
      }).catch(toastError);
    });
  }

  function restoreSnapshot(id) {
    var data = configData();
    var snapshot = null;
    (data.snapshots || []).forEach(function (item) { if (item.id === id) snapshot = item; });
    UI.confirm({
      title: '回滚配置快照',
      html: '将把 my.cnf 恢复到快照 <b class="mono">' + esc(id) + '</b>（' + (snapshot ? fmtTs(snapshot.created_at) : '') + '）。当前未保存的修改会丢失。',
      danger: true,
      okText: '确认回滚'
    }).then(function (ok) {
      if (!ok) return;
      api('cnf_restore', { ver: state.current, id: id }).then(function () {
        UI.toast('已回滚到快照 ' + id, 'ok');
        state.config.pending = {};
        reloadVersionsAndTab();
      }).catch(toastError);
    });
  }

  function editRuntimeVar(key) {
    var runtime = state.config.runtime;
    if (!runtime) return;
    var current = runtime.vars[key];
    var dialog = UI.modal({
      title: '临时修改运行时变量',
      narrow: true,
      body: '<div class="sm-form-grid"><div class="sm-field"><label>变量名</label><input class="sm-input sm-mono" value="' + esc(key) + '" disabled></div>' +
        '<div class="sm-field"><label>值</label><input class="sm-input sm-mono" id="smRuntimeValue" value="' + esc(current) + '"></div></div>' +
        '<div class="sm-info-box" style="margin-top:10px">等价于 SET GLOBAL ' + esc(key) + ' = ...，只对当前运行实例生效，重启后恢复 my.cnf 配置。',
      foot: '<button class="sm-btn" data-close>取消</button><button class="sm-btn primary" id="smRuntimeSave">应用</button>'
    });
    dialog.q('#smRuntimeSave').addEventListener('click', function () {
      var value = (dialog.q('#smRuntimeValue').value || '').trim();
      api('runtime_set', { ver: state.current, key: key, value: value }).then(function (result) {
        dialog.close();
        runtime.vars[key] = String(result.value);
        UI.toast(key + ' 已临时改为 ' + result.value, 'ok');
        renderTab();
      }).catch(toastError);
    });
  }

  function loadRuntimeVars() {
    state.config.runtimeLoading = true;
    api('runtime_vars', { ver: state.current, limit: 200 }).then(function (data) {
      state.config.runtime = data;
      state.config.runtimeLoading = false;
      renderTab();
    }).catch(function (error) {
      state.config.runtimeLoading = false;
      toastError(error);
    });
  }
  function switchToTabWithVersion(tab) {
    // 单实例：目标页签始终作用于唯一实例，无需切版本
    switchTab(tab, { force: true });
  }

  function doServiceAction(action) {
    var labels = { start: '启动', stop: '停止', restart: '重启', reload: '重载' };
    var danger = action === 'stop' || action === 'restart';
    var notes = {
      stop: '停止后所有现有连接会立即断开，业务将不可用，直到再次启动。',
      restart: '重启期间业务会短暂中断（通常数秒），请确认不在发布或跑批窗口。',
      reload: '重载只重新读取部分配置并刷新权限表，不会中断连接。',
      start: '启动后实例会监听配置的端口，请确认该端口未被占用。'
    };
    UI.confirm({
      title: '确认' + labels[action] + ' MySQL ' + state.current,
      html: '即将对实例 <b class="mono">' + esc(state.current) + '</b> 执行「' + labels[action] + '」操作。',
      note: notes[action] || '',
      danger: danger,
      okText: '确认' + labels[action]
    }).then(function (ok) {
      if (!ok) return;
      api('service_action', { ver: state.current, action: action }).then(function (result) {
        UI.toast('MySQL ' + (labels[action] || action) + '完成', 'ok');
        void result;
        loadVersions().catch(function () {}).then(function () { reloadCurrent(); });
      }).catch(toastError);
    });
  }

  function killProcess(id) {
    var list = (state.data.service && state.data.service.processes) || [];
    var proc = null;
    list.forEach(function (item) { if (String(item.id) === String(id)) proc = item; });
    if (!proc) { UI.toast('进程不存在', 'err'); return; }
    UI.confirm({
      title: '终止连接 ' + proc.id,
      html: UI.kv('用户', esc(proc.user) + '@' + esc(proc.host)) +
        UI.kv('数据库', esc(proc.db || '--')) +
        UI.kv('执行时间', proc.time + ' 秒') +
        '<div class="sm-code" style="margin-top:8px">' + esc(proc.info || '（空）') + '</div>',
      note: 'KILL 会强制中断该连接，正在执行的事务会回滚；请确认不是关键业务。',
      danger: true,
      okText: '终止连接'
    }).then(function (ok) {
      if (!ok) return;
      api('kill_process', { ver: state.current, id: id }).then(function () {
        UI.toast('连接 ' + id + ' 已终止', 'ok');
        reloadCurrent();
      }).catch(toastError);
    });
  }

  function startBackup() {
    var all = $('#smBackupAll');
    var allChecked = all ? all.checked : true;
    var selected = [];
    $$('[data-backup-db]').forEach(function (input) { if (input.checked) selected.push(input.getAttribute('data-backup-db')); });
    if (!allChecked && !selected.length) { UI.toast('请至少选择一个数据库，或勾选所有数据库', 'warn'); return; }
    var type = state.backup.type || 'logical';
    var note = ($('#smBackupNote') || {}).value || '';
    var compress = !!(($('#smBackupCompress') || {}).checked);
    var lock = !!(($('#smBackupLock') || {}).checked);
    UI.confirm({
      title: '开始备份 MySQL ' + state.current,
      html: UI.kv('类型', type === 'physical' ? '物理备份' : '逻辑备份') +
        UI.kv('范围', allChecked ? '所有数据库' : selected.join(', ')) +
        UI.kv('压缩', compress ? '是' : '否') +
        UI.kv('备注', esc(note || '--')),
      note: type === 'physical' ? '物理备份要求 InnoDB 引擎，备份期间不要执行 DDL。' : '逻辑备份通过 mysqldump 导出，锁表选项会影响写入。',
      okText: '开始备份'
    }).then(function (ok) {
      if (!ok) return;
      api('backup_start', {
        ver: state.current, type: type,
        databases: allChecked ? '' : selected.join(','),
        note: note, compress: compress ? '1' : '0', lock_tables: lock ? '1' : '0'
      }).then(function (result) {
        state.backup.jobId = result.job_id;
        UI.toast('备份任务已提交', 'ok');
        refreshJobBadge();
        switchTab('backup', { force: true });
      }).catch(toastError);
    });
  }

  var Actions = {
    refresh: function () {
      loadVersions().catch(function () {}).then(function () { reloadCurrent(); });
    },
    retry: function () {
      loadVersions().catch(function () {}).then(function () { reloadCurrent(); });
    },
    alertFix: function (el) {
      var fix = String(el.getAttribute('data-fix') || '');
      if (fix === 'install' || /^upgrade:/.test(fix)) { switchTab('install', { force: true }); return; }
      if (/^service:/.test(fix)) { switchToTabWithVersion('service', fix.split(':')[1]); return; }
      if (/^config:/.test(fix)) { switchToTabWithVersion('config', fix.split(':')[1]); return; }
      switchTab('overview', { force: true });
    },
    gotoInstall: function () { switchTab('install', { force: true }); },
    gotoService: function () { switchToTabWithVersion('service'); },
    gotoConfig: function () { switchToTabWithVersion('config'); },
    gotoMonitor: function () { switchTab('monitor', { force: true }); },
    jobs: function () { openJobsDrawer(); },
    jobFilter: function (el) {
      if (!state.drawer) return;
      state.drawer.filter = el.getAttribute('data-filter');
      state.drawer.job = '';
      loadJobsDrawer();
    },
    jobSelect: function (el) {
      if (!state.drawer) return;
      state.drawer.job = el.getAttribute('data-job');
      renderJobDetail();
    },
    jobCancel: function (el) {
      var jobId = el.getAttribute('data-job');
      UI.confirm({ title: '取消任务', html: '确定取消任务 <span class="mono">' + esc(jobId) + '</span> 吗？', danger: true, okText: '取消任务' }).then(function (ok) {
        if (!ok) return;
        api('job_cancel', { job_id: jobId }).then(function () {
          UI.toast('已发送取消请求', 'ok');
          refreshJobBadge();
          if (state.drawer) loadJobsDrawer();
        }).catch(toastError);
      });
    },
    cancelJob: function (el) {
      var jobId = el.getAttribute('data-job');
      UI.confirm({ title: '取消任务', html: '取消后已执行的步骤不会自动回滚，请确认。', danger: true, okText: '取消任务' }).then(function (ok) {
        if (!ok) return;
        api('job_cancel', { job_id: jobId }).then(function () {
          UI.toast('已发送取消请求', 'ok');
          refreshJobBadge();
        }).catch(toastError);
      });
    },
    installCheck: function () { runInstallCheck(); },
    installSubmit: function () { submitInstall(); },
    panelRepair: function (el) {
      UI.confirm({
        title: '一键修复面板集成',
        html: '将写入 <span class="mono">/www/server/mysql/version.pl</span>、<span class="mono">/etc/init.d/mysqld</span>，并把本实例 root 凭据同步到面板 <span class="mono">config.mysql_root</span>。',
        note: '修复后面板原生「数据库」页可直接管理本实例；过程不会重启 MySQL。',
        okText: '开始修复'
      }).then(function (ok) {
        if (!ok) return;
        if (!busy(el, '修复中…')) return;
        api('panel_repair').then(function (result) {
          idle(el);
          var fixed = (result && result.fixed) || [];
          UI.toast('面板集成已修复' + (fixed.length ? '（' + fixed.length + ' 项）' : ''), 'ok');
          state.data.panel = null;
          switchTab('overview', { force: true });
        }).catch(function (error) { idle(el); toastError(error); });
      });
    },
    closePlugin: function () { closePlugin(); },
    binlogInfo: function (el) {
      openBinlogInfo(el.getAttribute('data-path') || '', el.getAttribute('data-name') || '');
    },
    uninstall: function (el) { openUninstall(el.getAttribute('data-ver')); },
    serviceAction: function (el) { doServiceAction(el.getAttribute('data-do')); },
    killProcess: function (el) { killProcess(el.getAttribute('data-id')); },
    dbCreate: function () { openCreateDb(); },
    dbDrop: function (el) { openDropDb(el.getAttribute('data-db')); },
    dbDetail: function (el) {
      var name = el.getAttribute('data-db');
      if (!busy(el, '读取中…')) return;
      api('db_detail', { ver: state.current, db: name }).then(function (detail) {
        state.db.detail = detail;
        state.db.sub = 'detail';
        state.db.lastOutput = null;
        renderTab();
      }).catch(function (error) { idle(el); toastError(error); });
    },
    dbBack: function () {
      state.db.sub = 'list';
      state.db.detail = null;
      state.db.lastOutput = null;
      renderTab();
    },
    dbQueryJump: function (el) {
      var db = el.getAttribute('data-db') || '';
      state.db.sub = 'query';
      state.db.query.db = db;
      state.db.query.error = null;
      if (!state.db.query.sql) state.db.query.sql = db ? 'SHOW TABLES;' : 'SELECT VERSION();';
      renderTab();
    },
    dbTableAction: function (el) { openTableAction(el.getAttribute('data-table'), el.getAttribute('data-op')); },
    dbQueryRun: function () { runSqlQuery(); },
    dbQueryClear: function () {
      state.db.query.sql = '';
      state.db.query.result = null;
      state.db.query.error = null;
      renderTab();
    },
    dbQuerySample: function (el) {
      state.db.query.sql = el.getAttribute('data-sql') || '';
      state.db.query.error = null;
      renderTab();
      runSqlQuery();
    },
    userCreate: function () { openCreateUser(); },
    userGrants: function (el) { openUserGrants(el.getAttribute('data-user'), el.getAttribute('data-host')); },
    userPassword: function (el) { openUserPassword(el.getAttribute('data-user'), el.getAttribute('data-host')); },
    userLock: function (el) {
      var user = el.getAttribute('data-user');
      var host = el.getAttribute('data-host');
      var locked = el.getAttribute('data-locked') === '1';
      UI.confirm({
        title: locked ? '解锁用户' : '锁定用户',
        html: (locked ? '解锁后 ' : '锁定后 ') + '<b class="mono">' + esc(userKey(user, host)) + '</b>' + (locked ? ' 可以重新登录。' : ' 将无法登录，已有连接不会断开。'),
        okText: locked ? '解除锁定' : '锁定账号'
      }).then(function (ok) {
        if (!ok) return;
        api('user_lock', { ver: state.current, user: user, host: host, locked: locked ? '0' : '1' }).then(function () {
          UI.toast(locked ? '用户已解锁' : '用户已锁定', 'ok');
          reloadCurrent();
        }).catch(toastError);
      });
    },
    userDrop: function (el) {
      var user = el.getAttribute('data-user');
      var host = el.getAttribute('data-host');
      var expect = userKey(user, host);
      UI.confirm({
        title: '删除用户 ' + expect,
        html: '将执行 DROP USER，并回收其全部权限。该操作不可恢复。',
        note: '删除前请确认没有业务仍在使用该账号。',
        danger: true,
        okText: '永久删除',
        input: { label: '输入 ' + expect + ' 确认', placeholder: expect, expect: expect, required: true }
      }).then(function (value) {
        if (!value) return;
        api('user_drop', { ver: state.current, user: user, host: host, confirm: value }).then(function () {
          UI.toast('用户 ' + expect + ' 已删除', 'ok');
          reloadCurrent();
        }).catch(toastError);
      });
    },
    generatePassword: function (el) {
      var target = document.getElementById(el.getAttribute('data-target'));
      if (!target) return;
      target.value = randomPassword();
      target.dispatchEvent(new Event('input', { bubbles: true }));
      UI.toast('已生成随机密码', 'ok');
    },
    grantPrivs: function (el) { applyGrant(el, true); },
    revokePrivs: function (el) { applyGrant(el, false); },
    backupStart: function () { startBackup(); },
    backupType: function (el) {
      state.backup.type = el.getAttribute('data-type');
      renderTab();
    },
    backupFilter: function (el) {
      state.backup.filter = el.getAttribute('data-type');
      renderTab();
    },
    backupRestore: function (el) { openRestore(el.getAttribute('data-file')); },
    backupVerify: function (el) {
      var file = el.getAttribute('data-file');
      if (!busy(el, '校验中…')) return;
      api('backup_verify', { ver: state.current, file: file }).then(function (result) {
        idle(el);
        UI.modal({
          title: '备份校验结果',
          narrow: true,
          body: '<div class="sm-code">' + esc(file) + '</div>' +
            UI.kv('结果', result.ok ? UI.pill('通过', 'ok') : UI.pill('失败', 'err')) +
            UI.kv('大小', fmtBytes(result.size)) +
            UI.kv('表数量', String(result.tables == null ? '--' : result.tables)) +
            UI.kv('sha256', esc(result.sha256 || '--'), true) +
            UI.kv('耗时', (result.elapsed_ms || 0) + ' ms') +
            (result.error ? '<div class="sm-error-box" style="margin-top:8px">' + esc(result.error) + '</div>' : ''),
          foot: '<button class="sm-btn" data-close>关闭</button>'
        });
        reloadCurrent();
      }).catch(function (error) { idle(el); toastError(error); });
    },
    backupDelete: function (el) {
      var file = el.getAttribute('data-file');
      UI.confirm({
        title: '删除备份文件',
        html: '将删除 <span class="mono">' + esc(file) + '</span>，删除后无法恢复。',
        note: '如果这是最后一份可用备份，请先创建新的备份。',
        danger: true,
        okText: '永久删除',
        input: { label: '输入文件名确认', placeholder: file, expect: file, required: true }
      }).then(function (value) {
        if (!value) return;
        api('backup_delete', { ver: state.current, file: file, confirm: '1' }).then(function () {
          UI.toast('备份已删除', 'ok');
          reloadCurrent();
        }).catch(toastError);
      });
    },
    backupSchedule: function () { openBackupSchedule(); },
    cnfToggle: function (el) {
      var section = el.getAttribute('data-section');
      state.config.open[section] = !state.config.open[section];
      renderTab();
    },
    cnfKb: function (el) {
      var id = pendingId(el.getAttribute('data-section'), el.getAttribute('data-key'));
      state.config.kbOpen[id] = !state.config.kbOpen[id];
      renderTab();
    },
    cnfMarkRemove: function (el) {
      var section = el.getAttribute('data-section');
      var key = el.getAttribute('data-key');
      var remove = el.getAttribute('data-remove') === '1';
      var id = pendingId(section, key);
      var pending = state.config.pending[id];
      if (!remove) {
        if (pending && pending.added) delete state.config.pending[id];
        else if (pending) {
          pending.remove = false;
          if (String(pending.value) === String(pending.orig)) delete state.config.pending[id];
        }
        renderTab();
        return;
      }
      if (pending && pending.added) { delete state.config.pending[id]; renderTab(); return; }
      var rows = ((configData().cnf || {}).sections || {})[section] || [];
      var row = null;
      rows.forEach(function (item) { if (item.key === key) row = item; });
      state.config.pending[id] = {
        section: section, key: key,
        value: pending ? pending.value : (row ? row.value : ''),
        orig: row ? row.value : '', remove: true, added: false
      };
      renderTab();
    },
    cnfSave: function () { openSaveDiff(); },
    cnfReset: function () {
      if (!configChangedCount()) return;
      UI.confirm({ title: '放弃变更', html: '将丢弃当前所有未保存的 my.cnf 修改。', danger: true, okText: '放弃变更' }).then(function (ok) {
        if (!ok) return;
        state.config.pending = {};
        renderTab();
        UI.toast('已放弃未保存变更', 'ok');
      });
    },
    cnfAddVar: function () { openAddVariable(); },
    cnfExpandAll: function () {
      var sections = cnfSections();
      var anyClosed = sections.some(function (section) { return !state.config.open[section]; });
      sections.forEach(function (section) { state.config.open[section] = anyClosed; });
      renderTab();
    },
    cnfFix: function (el) { applyDiagnoseFix(el.getAttribute('data-key'), el.getAttribute('data-value')); },
    cnfApplyProfile: function (el) { applyProfile(el.getAttribute('data-profile')); },
    cnfRestore: function (el) { restoreSnapshot(el.getAttribute('data-id')); },
    runtimeLoad: function () { loadRuntimeVars(); },
    runtimeEdit: function (el) { editRuntimeVar(el.getAttribute('data-key')); },
    monitorRange: function (el) {
      var range = el.getAttribute('data-range');
      if (range === state.monitor.range) return;
      state.monitor.range = range;
      state.monitor.snapshot = null;
      switchTab('monitor', { force: true });
    },
    monitorToggle: function () {
      var status = (state.data.monitor && state.data.monitor.status) || {};
      var observer = status.observer || {};
      var enabled = status.enabled != null ? !!status.enabled : (observer.enabled !== false);
      var next = enabled ? '0' : '1';
      api('monitor_toggle', { enabled: next }).then(function (result) {
        UI.toast(result.enabled ? '采集器已启用' : '采集器已暂停', 'ok');
        reloadCurrent();
      }).catch(toastError);
    },
    monitorReplication: function () {
      state.monitor.repl = null;
      loadReplication();
    },
    monitorDiagnose: function () {
      state.monitor.diagnose = null;
      loadMonitorDiagnose();
    },
    logKind: function (el) {
      var kind = el.getAttribute('data-kind');
      var path = el.getAttribute('data-path');
      if (kind === state.log.kind && (!path || path === state.log.file)) return;
      state.log.kind = kind;
      state.log.file = path || '';
      switchTab('log', { force: true });
    },
    logRefresh: function () { switchTab('log', { force: true }); }
  };

  function applyGrant(el, isGrant) {
    var user = el.getAttribute('data-user');
    var host = el.getAttribute('data-host');
    var scope = $('#smGrantScope');
    var privs = $$('[data-grant-priv]').filter(function (input) { return !!input.checked; }).map(function (input) { return input.getAttribute('data-grant-priv'); });
    if (!scope) { UI.toast('请先打开权限详情', 'err'); return; }
    if (!privs.length) { UI.toast('请至少选择一项权限', 'warn'); return; }
    var payload = {
      ver: state.current, user: user, host: host,
      db: scope.value, privs: JSON.stringify(privs)
    };
    api(isGrant ? 'user_grant' : 'user_revoke', payload).then(function () {
      UI.toast(isGrant ? '授权已生效' : '权限已回收', 'ok');
      var box = $('#smGrantsBody');
      if (box) renderGrantsInto(box, user, host);
      if (state.tab === 'user') switchTab('user', { force: true });
    }).catch(toastError);
  }
  // ---------------------------------------------------------------- 事件绑定
  function filterRowsFrom(input) {
    var scope = (input.closest && input.closest('.sm-card')) || rootEl();
    if (!scope) return;
    var query = String(input.value || '').trim().toLowerCase();
    $$('tbody tr', scope).forEach(function (row) {
      if (row.querySelectorAll('td').length < 2) return;
      row.style.display = !query || row.textContent.toLowerCase().indexOf(query) >= 0 ? '' : 'none';
    });
  }
  function onClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var tab = target.closest('#smTabs .sm-tab');
    if (tab) {
      var tabId = tab.getAttribute('data-tab');
      if (tabId) { switchTab(tabId); return; }
    }
    var actionEl = target.closest('[data-act]');
    if (!actionEl) return;
    var name = actionEl.getAttribute('data-act');
    var fn = Actions[name];
    if (!fn) return;
    event.preventDefault();
    try {
      fn(actionEl, event);
    } catch (error) {
      toastError(error);
    }
  }

  function onInput(event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    if (target.hasAttribute('data-cnf-key')) { markCnfChanged(target); return; }
    if (target.hasAttribute('data-db-search')) { state.db.search = target.value; filterRowsFrom(target); return; }
    if (target.hasAttribute('data-user-search')) { state.user.search = target.value; filterRowsFrom(target); return; }
    if (target.hasAttribute('data-runtime-search')) { state.config.runtimeQuery = target.value; filterRowsFrom(target); return; }
    if (target.hasAttribute('data-log-query')) { state.log.query = target.value; renderLogBody(); return; }
  }

  function onChange(event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    if (target.id === 'smLogLines') {
      state.log.lines = Number(target.value) || 200;
      api('logs_tail', { ver: state.current, kind: state.log.kind, lines: state.log.lines }).then(function (data) {
        if (state.data.log) state.data.log.tail = data;
        renderTab();
      }).catch(toastError);
      return;
    }
    if (target.id === 'smLogAuto') {
      state.log.autoScroll = !!target.checked;
      var body = $('#smLogBody');
      if (body && state.log.autoScroll) body.scrollTop = body.scrollHeight;
    }
  }

  function onKeydown(event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    if (target.id === 'smSqlText' && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      runSqlQuery();
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && target.getAttribute('role') === 'button' &&
        !/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(target.tagName)) {
      event.preventDefault();
      target.click();
    }
  }

  // ---------------------------------------------------------------- 启动绑定
  function bind() {
    var root = rootEl();
    if (!root) return;
    if (root.getAttribute('data-sm-bound') === '1') return;
    root.setAttribute('data-sm-bound', '1');
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('keydown', onKeydown);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
