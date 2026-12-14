/*!
 * SMCharts —— 数据库管理器前端的轻量 SVG 图表
 *
 * 设计约束：
 *   1. 原生 SVG + DOM，无任何第三方依赖；
 *   2. 折线 / 面积 / 柱状 / 环形 / 迷你走势，全部按容器宽度自适应；
 *   3. 只读取 #sm-root 上的 --sm-* 变量取色，自动跟随浅色/深色模式；
 *   4. 每个实例一个 ResizeObserver，页面切换时用 destroyAll() 统一释放。
 */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var PALETTE = ['#20a53a', '#2f7de1', '#d48806', '#d93026', '#7c3aed'];
  var instances = [];
  var gene = 0;

  // ---------------------------------------------------------------- 基础工具
  function el(name, attrs, parent) {
    var node = document.createElementNS(NS, name);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] != null) node.setAttribute(k, String(attrs[k]));
      });
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function cssVar(name, fallback) {
    var host = document.getElementById('sm-root');
    var value = '';
    try {
      if (host) value = getComputedStyle(host).getPropertyValue(name);
    } catch (e) {}
    value = (value || '').trim();
    return value || fallback;
  }

  function palette(i) {
    return PALETTE[i % PALETTE.length];
  }

  function fmtNum(n) {
    n = Number(n) || 0;
    var abs = Math.abs(n);
    if (abs >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (abs >= 10000) return (n / 1000).toFixed(1) + 'k';
    if (abs >= 1000) return (n / 1000).toFixed(1) + 'k';
    if (abs >= 100) return String(Math.round(n));
    if (abs >= 10) return (Math.round(n * 10) / 10).toString();
    return (Math.round(n * 100) / 100).toString();
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function clockLabel(ts, range) {
    var d = new Date(Number(ts) * 1000);
    if (isNaN(d.getTime())) return '';
    if (range === '24h') return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    if (range === '6h') return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function niceMax(value) {
    var v = Number(value) || 0;
    if (v <= 0) return 1;
    var exp = Math.floor(Math.log(v) / Math.LN10);
    var base = Math.pow(10, exp);
    var norm = v / base;
    var step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
    return step * base;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function paletteColor(i, opts) {
    if (opts && opts.color) return opts.color;
    return cssVar('--sm-chart-' + (i + 1), palette(i));
  }

  // 图表容器：统一类名、位置基准与 tooltip 节点
  function prepare(host, height) {
    if (!host) return null;
    host.classList.add('sm-chart');
    host.style.height = (height || 150) + 'px';
    var tip = host.querySelector('.sm-chart-tip');
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'sm-chart-tip';
      host.appendChild(tip);
    }
    return tip;
  }

  function observe(host, chart) {
    if (typeof ResizeObserver === 'undefined') return null;
    var timer = 0;
    var ro = new ResizeObserver(function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (!chart.destroyed) chart.draw();
      }, 40);
    });
    ro.observe(host);
    return ro;
  }

  // ---------------------------------------------------------------- 折线 / 面积
  function lineChart(host, options) {
    if (!host) return null;
    var opts = options || {};
    var tip = prepare(host, opts.height || 150);
    var chart = {
      el: host,
      opts: opts,
      tip: tip,
      destroyed: false,
      series: (opts.series || []).map(function (s, i) {
        return {
          name: s.name || '系列' + (i + 1),
          values: (s.values || []).map(Number),
          color: s.color || paletteColor(i, opts),
          key: s.key || String(i)
        };
      }),
      labels: (opts.labels || []).slice()
    };

    chart.update = function (next) {
      if (this.destroyed) return;
      next = next || {};
      if (next.series) {
        this.series = next.series.map(function (s, i) {
          return {
            name: s.name || '系列' + (i + 1),
            values: (s.values || []).map(Number),
            color: s.color || paletteColor(i, opts),
            key: s.key || String(i)
          };
        });
      }
      if (next.labels) this.labels = next.labels.slice();
      if (next.yMax != null) this.opts.yMax = next.yMax;
      if (next.yMin != null) this.opts.yMin = next.yMin;
      this.draw();
    };

    chart.draw = function () {
      if (this.destroyed) return;
      drawLine(this);
    };

    chart.destroy = function () {
      this.destroyed = true;
      if (this.ro) this.ro.disconnect();
      clear(this.el);
      this.el.classList.remove('sm-chart');
      var idx = instances.indexOf(this);
      if (idx >= 0) instances.splice(idx, 1);
    };

    chart.ro = observe(host, chart);
    instances.push(chart);
    chart.draw();
    return chart;
  }

  function drawLine(chart) {
    var host = chart.el;
    var opts = chart.opts;
    var w = host.clientWidth || 520;
    var h = host.clientHeight || opts.height || 150;
    if (w < 8 || h < 8) return;
    clear(host);
    var tip = document.createElement('div');
    tip.className = 'sm-chart-tip';
    host.appendChild(tip);
    chart.tip = tip;
    var svg = el('svg', { viewBox: '0 0 ' + w + ' ' + h, width: w, height: h, role: 'img' }, host);
    var pad = { l: opts.padLeft == null ? 40 : opts.padLeft, r: 12, t: 12, b: 22 };
    var iw = Math.max(20, w - pad.l - pad.r);
    var ih = Math.max(20, h - pad.t - pad.b);
    var all = [];
    chart.series.forEach(function (s) {
      s.values.forEach(function (v) { if (isFinite(v)) all.push(v); });
    });
    var dataMax = all.length ? Math.max.apply(null, all) : (opts.yMax || 1);
    var dataMin = all.length ? Math.min.apply(null, all) : 0;
    var yMax = opts.yMax != null ? Number(opts.yMax) : niceMax(dataMax * 1.12);
    var yMin = opts.yMin != null ? Number(opts.yMin) : Math.min(0, dataMin);
    if (yMax <= yMin) yMax = yMin + 1;

    var grid = el('g', { class: 'sm-chart-grid' }, svg);
    var ticks = 4;
    for (var i = 0; i <= ticks; i++) {
      var y = pad.t + ih - (ih * i) / ticks;
      el('line', { x1: pad.l, y1: y, x2: pad.l + iw, y2: y, class: 'sm-chart-gridline' }, grid);
      var label = el('text', { x: pad.l - 6, y: y + 3, 'text-anchor': 'end', class: 'sm-chart-axis' }, grid);
      label.textContent = (opts.yFormat ? opts.yFormat(yMin + ((yMax - yMin) * i) / ticks) : fmtNum(yMin + ((yMax - yMin) * i) / ticks));
    }

    var count = 0;
    chart.series.forEach(function (s) { count = Math.max(count, s.values.length); });
    var xOf = function (idx) {
      if (count <= 1) return pad.l + iw / 2;
      return pad.l + (iw * idx) / (count - 1);
    };
    var series = chart.series;

    series.forEach(function (s) {
      var pts = [];
      s.values.forEach(function (v, idx) {
        var y = pad.t + ih - (ih * (v - yMin)) / (yMax - yMin);
        if (y < pad.t) y = pad.t;
        if (y > pad.t + ih) y = pad.t + ih;
        pts.push([xOf(idx), y]);
      });
      if (!pts.length) return;
      if (opts.area !== false && (opts.area === true || series.length === 1)) {
        var gid = 'smg-' + (++gene);
        var defs = el('defs', null, svg);
        var grad = el('linearGradient', { id: gid, x1: '0', y1: '0', x2: '0', y2: '1' }, defs);
        el('stop', { offset: '0%', 'stop-color': s.color, 'stop-opacity': '0.25' }, grad);
        el('stop', { offset: '100%', 'stop-color': s.color, 'stop-opacity': '0.02' }, grad);
        var d = 'M ' + pts.map(function (p) { return p[0] + ' ' + p[1]; }).join(' L ');
        d += ' L ' + pts[pts.length - 1][0] + ' ' + (pad.t + ih) + ' L ' + pts[0][0] + ' ' + (pad.t + ih) + ' Z';
        el('path', { d: d, fill: 'url(#' + gid + ')', stroke: 'none' }, svg);
      }
      var linePath = pts.map(function (p, idx) {
        return (idx === 0 ? 'M ' : 'L ') + p[0] + ' ' + p[1];
      }).join(' ');
      el('path', { d: linePath, fill: 'none', stroke: s.color, 'stroke-width': 1.8, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      var last = pts[pts.length - 1];
      el('circle', { cx: last[0], cy: last[1], r: 2.6, fill: s.color }, svg);
    });

    // X 轴：只标首 / 中 / 尾，避免拥挤
    var labelIdx = count <= 1 ? [0] : [0, Math.floor((count - 1) / 2), count - 1];
    labelIdx.forEach(function (idx) {
      var text = el('text', { x: xOf(idx), y: h - 6, 'text-anchor': idx === 0 ? 'start' : (idx === count - 1 ? 'end' : 'middle'), class: 'sm-chart-axis' }, svg);
      text.textContent = chart.labels[idx] != null ? clockLabel(chart.labels[idx], opts.range) : '';
    });

    // 悬浮十字线与提示
    if (opts.tooltip !== false && count > 0) {
      var cross = el('line', { x1: 0, y1: pad.t, x2: 0, y2: pad.t + ih, class: 'sm-chart-cross', opacity: 0 }, svg);
      var dots = series.map(function (s) {
        return el('circle', { cx: 0, cy: 0, r: 3.2, fill: s.color, stroke: cssVar('--sm-bg', '#fff'), 'stroke-width': 1.5, opacity: 0 }, svg);
      });
      var move = function (event) {
        var rect = svg.getBoundingClientRect();
        var rel = event.clientX - rect.left;
        var idx = Math.round(((rel - pad.l) / iw) * (count - 1));
        if (idx < 0) idx = 0;
        if (idx > count - 1) idx = count - 1;
        var x = xOf(idx);
        cross.setAttribute('x1', x);
        cross.setAttribute('x2', x);
        cross.setAttribute('opacity', '1');
        dots.forEach(function (dot, si) {
          var s = series[si];
          if (!s || s.values[idx] == null) { dot.setAttribute('opacity', '0'); return; }
          var y = pad.t + ih - (ih * (s.values[idx] - yMin)) / (yMax - yMin);
          dot.setAttribute('cx', x);
          dot.setAttribute('cy', y);
          dot.setAttribute('opacity', '1');
        });
        var rows = series.map(function (s) {
          return '<span class="sm-tip-row"><i style="background:' + s.color + '"></i>' +
            escapeHtml(s.name) + '<b>' + (opts.valueFormat ? opts.valueFormat(s.values[idx]) : fmtNum(s.values[idx])) + '</b></span>';
        }).join('');
        tip.innerHTML = '<div class="sm-tip-time">' + escapeHtml(chart.labels[idx] != null ? clockLabel(chart.labels[idx], opts.range) : '') + '</div>' + rows;
        tip.style.opacity = '1';
        var left = Math.min(Math.max(x + 12, 8), w - 128);
        tip.style.left = left + 'px';
        tip.style.top = Math.max(8, pad.t + 2) + 'px';
      };
      svg.addEventListener('pointermove', move);
      svg.addEventListener('pointerleave', function () {
        cross.setAttribute('opacity', '0');
        dots.forEach(function (dot) { dot.setAttribute('opacity', '0'); });
        tip.style.opacity = '0';
      });
    }

    if (opts.legend && series.length > 1) {
      var lg = document.createElement('div');
      lg.className = 'sm-chart-legend';
      lg.innerHTML = series.map(function (s) {
        return '<span><i style="background:' + s.color + '"></i>' + escapeHtml(s.name) + '</span>';
      }).join('');
      host.appendChild(lg);
    }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------------------------------------------------------------- 柱状
  function barsChart(host, options) {
    if (!host) return null;
    var opts = options || {};
    var tip = prepare(host, opts.height || 120);
    var chart = { el: host, opts: opts, tip: tip, destroyed: false, items: opts.items || [] };

    chart.update = function (next) {
      if (this.destroyed) return;
      if (next && next.items) this.items = next.items;
      this.draw();
    };
    chart.draw = function () { if (!this.destroyed) drawBars(this); };
    chart.destroy = function () {
      this.destroyed = true;
      if (this.ro) this.ro.disconnect();
      clear(this.el);
      this.el.classList.remove('sm-chart');
      var idx = instances.indexOf(this);
      if (idx >= 0) instances.splice(idx, 1);
    };
    chart.ro = observe(host, chart);
    instances.push(chart);
    chart.draw();
    return chart;
  }

  function drawBars(chart) {
    var host = chart.el;
    var opts = chart.opts;
    var w = host.clientWidth || 420;
    var h = host.clientHeight || opts.height || 120;
    if (w < 8 || h < 8) return;
    clear(host);
    var tip = document.createElement('div');
    tip.className = 'sm-chart-tip';
    host.appendChild(tip);
    var items = chart.items || [];
    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'sm-chart-empty';
      empty.textContent = opts.empty || '暂无数据';
      host.appendChild(empty);
      return;
    }
    var svg = el('svg', { viewBox: '0 0 ' + w + ' ' + h, width: w, height: h, role: 'img' }, host);
    var pad = { l: 34, r: 8, t: 10, b: 20 };
    var iw = Math.max(10, w - pad.l - pad.r);
    var ih = Math.max(10, h - pad.t - pad.b);
    var max = niceMax(Math.max.apply(null, items.map(function (it) { return Number(it.value) || 0; })) * 1.12);
    var ticks = 3;
    for (var i = 0; i <= ticks; i++) {
      var y = pad.t + ih - (ih * i) / ticks;
      el('line', { x1: pad.l, y1: y, x2: pad.l + iw, y2: y, class: 'sm-chart-gridline' }, svg);
      var label = el('text', { x: pad.l - 6, y: y + 3, 'text-anchor': 'end', class: 'sm-chart-axis' }, svg);
      label.textContent = fmtNum((max * i) / ticks);
    }
    var gap = items.length > 18 ? 1 : Math.max(2, Math.min(8, iw / items.length / 4));
    var bw = Math.max(1, (iw - gap * (items.length - 1)) / items.length);
    items.forEach(function (item, idx) {
      var value = Number(item.value) || 0;
      var barH = (ih * value) / max;
      var x = pad.l + idx * (bw + gap);
      var y = pad.t + ih - barH;
      var color = item.color || cssVar('--sm-green', '#20a53a');
      var bar = el('rect', { x: x, y: y, width: bw, height: Math.max(0, barH), rx: Math.min(3, bw / 2), fill: color, 'fill-opacity': '0.82' }, svg);
      bar.addEventListener('pointerenter', function () {
        tip.innerHTML = '<div class="sm-tip-time">' + escapeHtml(item.label || '') + '</div>' +
          '<span class="sm-tip-row"><i style="background:' + color + '"></i>' + escapeHtml(opts.name || '数值') + '<b>' + (opts.valueFormat ? opts.valueFormat(value) : fmtNum(value)) + '</b></span>';
        tip.style.opacity = '1';
        var left = Math.min(Math.max(x + bw / 2 - 50, 4), w - 128);
        tip.style.left = left + 'px';
        tip.style.top = Math.max(4, y - 6) + 'px';
      });
      bar.addEventListener('pointerleave', function () { tip.style.opacity = '0'; });
    });
    // 只标少量横轴标签，保证可读性
    var every = Math.max(1, Math.ceil(items.length / 8));
    items.forEach(function (item, idx) {
      if (idx % every !== 0 && idx !== items.length - 1) return;
      var text = el('text', { x: pad.l + idx * (bw + gap) + bw / 2, y: h - 5, 'text-anchor': 'middle', class: 'sm-chart-axis' }, svg);
      text.textContent = item.label || '';
    });
  }

  // ---------------------------------------------------------------- 环形
  function ringChart(host, options) {
    if (!host) return null;
    var opts = options || {};
    host.classList.add('sm-chart');
    var chart = { el: host, opts: opts, destroyed: false, value: Number(opts.value) || 0 };

    chart.update = function (value, next) {
      if (this.destroyed) return;
      if (value != null) this.value = Math.max(0, Math.min(1, Number(value)));
      if (next) this.opts = Object.assign({}, this.opts, next);
      this.draw();
    };
    chart.draw = function () { if (!this.destroyed) drawRing(this); };
    chart.destroy = function () {
      this.destroyed = true;
      if (this.ro) this.ro.disconnect();
      clear(this.el);
      this.el.classList.remove('sm-chart');
      var idx = instances.indexOf(this);
      if (idx >= 0) instances.splice(idx, 1);
    };
    chart.ro = observe(host, chart);
    instances.push(chart);
    chart.draw();
    return chart;
  }

  function drawRing(chart) {
    var host = chart.el;
    var opts = chart.opts;
    var w = host.clientWidth || opts.size || 120;
    var h = host.clientHeight || opts.height || w;
    var size = Math.min(w, h);
    if (size < 20) return;
    clear(host);
    var svg = el('svg', { viewBox: '0 0 ' + size + ' ' + size, width: size, height: size, role: 'img' }, host);
    var stroke = Math.max(6, size * 0.075);
    var r = size / 2 - stroke / 2 - 4;
    var c = size / 2;
    var track = el('circle', { cx: c, cy: c, r: r, fill: 'none', stroke: cssVar('--sm-line', '#e5e6eb'), 'stroke-width': stroke }, svg);
    track.setAttribute('opacity', '0.7');
    var value = Math.max(0, Math.min(1, chart.value));
    var color = opts.color;
    if (!color) {
      if (opts.warnBelow != null && value < opts.warnBelow) color = cssVar('--sm-red', '#d93026');
      else if (opts.warnBelow != null && value < opts.warnBelow + 0.08) color = cssVar('--sm-amber', '#d48806');
      else color = cssVar('--sm-green', '#20a53a');
    }
    if (opts.colorFor) color = opts.colorFor(value) || color;
    var dash = 2 * Math.PI * r;
    var arc = el('circle', { cx: c, cy: c, r: r, fill: 'none', stroke: color, 'stroke-width': stroke, 'stroke-linecap': 'round', 'stroke-dasharray': dash, 'stroke-dashoffset': dash * (1 - value), transform: 'rotate(-90 ' + c + ' ' + c + ')' }, svg);
    if (opts.label) {
      var label = el('text', { x: c, y: c + (opts.sub == null ? 4 : 9), 'text-anchor': 'middle', class: 'sm-ring-label' }, svg);
      label.textContent = opts.label;
    }
    if (opts.sub != null) {
      // 无副标题时把数值垂直居中，避免 96px 环里数字偏上
      var subY = opts.label ? c - 6 : c + 6;
      var sub = el('text', { x: c, y: subY, 'text-anchor': 'middle', class: 'sm-ring-value' }, svg);
      sub.textContent = String(opts.sub);
    }
  }

  // ---------------------------------------------------------------- 迷你走势
  function sparkChart(host, options) {
    if (!host) return null;
    var opts = options || {};
    host.classList.add('sm-chart');
    var chart = { el: host, opts: opts, destroyed: false, values: (opts.values || []).map(Number) };

    chart.update = function (values, next) {
      if (this.destroyed) return;
      if (values) this.values = values.map(Number);
      if (next) this.opts = Object.assign({}, this.opts, next);
      this.draw();
    };
    chart.draw = function () {
      if (this.destroyed) return;
      var w = this.el.clientWidth || 90;
      var h = this.el.clientHeight || this.opts.height || 34;
      if (w < 4 || h < 4) return;
      clear(this.el);
      var values = this.values.length ? this.values : [0, 0];
      var max = Math.max.apply(null, values);
      var min = Math.min.apply(null, values);
      if (max === min) max = min + 1;
      var svg = el('svg', { viewBox: '0 0 ' + w + ' ' + h, width: w, height: h, preserveAspectRatio: 'none' }, this.el);
      var pts = values.map(function (v, i) {
        var x = (w * i) / Math.max(1, values.length - 1);
        var y = h - 3 - ((h - 6) * (v - min)) / (max - min);
        return [x, y];
      });
      var path = pts.map(function (p, i) { return (i ? 'L ' : 'M ') + p[0] + ' ' + p[1]; }).join(' ');
      el('path', { d: path, fill: 'none', stroke: this.opts.color || cssVar('--sm-green', '#20a53a'), 'stroke-width': 1.6, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      var last = pts[pts.length - 1];
      el('circle', { cx: last[0], cy: last[1], r: 2, fill: this.opts.color || cssVar('--sm-green', '#20a53a') }, svg);
    };
    chart.destroy = function () {
      this.destroyed = true;
      if (this.ro) this.ro.disconnect();
      clear(this.el);
      this.el.classList.remove('sm-chart');
      var idx = instances.indexOf(this);
      if (idx >= 0) instances.splice(idx, 1);
    };
    chart.ro = observe(host, chart);
    instances.push(chart);
    chart.draw();
    return chart;
  }

  // ---------------------------------------------------------------- 对外接口
  function destroyAll() {
    instances.slice().forEach(function (chart) {
      try { chart.destroy(); } catch (e) {}
    });
    instances = [];
  }

  function resizeAll() {
    instances.slice().forEach(function (chart) {
      try { chart.draw(); } catch (e) {}
    });
  }

  window.SMCharts = {
    line: lineChart,
    multiLine: lineChart,
    area: lineChart,
    bars: barsChart,
    ring: ringChart,
    spark: sparkChart,
    destroyAll: destroyAll,
    resizeAll: resizeAll
  };
})();
