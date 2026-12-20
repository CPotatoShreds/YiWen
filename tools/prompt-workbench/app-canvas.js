/* Prompt workbench canvas part 1: board, groups, nodes, edges. */
(function () {
  'use strict';

  var WB = window.WB;
  var esc = WB.esc;
  var W = WB.D.canvas.w;
  var H = WB.D.canvas.h;

  var C = WB.Canvas = {};
  C.W = W;
  C.H = H;

  var viewport, board, groupsLayer, nodesLayer, labelsLayer, edgesFlow, zoomLabel;
  var matches = null;
  var drag = null;
  var pan = null;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function num(n) { return String(Math.round(n * 10) / 10); }

  C.rectOf = function (id) {
    var m = WB.metaById[id];
    if (!m) return { x: 0, y: 0, w: 1, h: 1 };
    var p = WB.positions[id];
    return { x: p ? p.x : m.x, y: p ? p.y : m.y, w: m.w, h: m.h };
  };

  /* ---------- groups & legend ---------- */

  function legendHTML() {
    var rows = [
      ['line main', '主流程 / 顺序'],
      ['line data', '数据 · 格式化输入'],
      ['line branch', '仍有未决，降下一级'],
      ['line resolved', '已决分支汇入'],
      ['line loop', '线索累加回环']
    ];
    var boxes = [
      ['box llm', 'LLM 提示词节点（可改）'],
      ['box external', '外部 API · 直连'],
      ['box source', '输入源'],
      ['box process', '格式化 / 汇总']
    ];
    function items(list) {
      return list.map(function (it) {
        return '<div class="lg-item"><span class="lg-' + it[0] + '"></span>' + it[1] + '</div>';
      }).join('');
    }
    return '<div class="legend-body">' +
      '<div class="legend-col"><div class="legend-h">连线</div>' + items(rows) + '</div>' +
      '<div class="legend-col"><div class="legend-h">节点</div>' + items(boxes) + '</div>' +
      '<div class="legend-foot">单击看详情 · 双击专注编辑 · 拖动节点排版 · 搜索覆盖提示词全文与占位符</div>' +
      '</div>';
  }

  function renderGroups() {
    var html = '';
    WB.groups.forEach(function (g) {
      var head = '<span class="group-title">' + esc(g.title) + '</span>' +
        '<span class="group-sub">' + esc(g.sub) + '</span>';
      if (g.caption) {
        head += '<span class="group-caption" title="' + esc(g.caption) + '">' + esc(g.caption) + '</span>';
      }
      var lanes = (g.lanes || []).map(function (ln) {
        return '<div class="lane-label" style="left:' + ln.x + 'px;top:' + ln.y + 'px">' + esc(ln.text) + '</div>';
      }).join('');
      var body = g.id === 'g_legend' ? legendHTML() : '';
      var foot = g.foot ? '<div class="group-foot">' + esc(g.foot) + '</div>' : '';
      html += '<div class="group" data-group="' + esc(g.id) + '" style="left:' + g.x + 'px;top:' + g.y + 'px;width:' + g.w + 'px;height:' + g.h + 'px">' +
        '<div class="group-head">' + head + '</div>' + lanes + body + foot + '</div>';
    });
    groupsLayer.innerHTML = html;
  }

  /* ---------- nodes ---------- */

  function shortTool(name) {
    return name.length > 18 ? name.slice(0, 17) + '…' : name;
  }

  function badgesHTML(m) {
    if (m.kind !== 'llm') {
      var names = { source: '输入源', process: '流程 · 只读', external: '外部 · 只读' };
      return '<span class="badge node-kind-' + m.kind + '">' + (names[m.kind] || esc(m.kind)) + '</span>';
    }
    var raw = WB.prompts[m.id] || {};
    var out = [];
    var toolName = raw.tool && raw.tool.function ? raw.tool.function.name : null;
    if (toolName) {
      out.push('<span class="badge tool" title="工具调用：' + esc(toolName) + '（非流式）">' + esc(shortTool(toolName)) + '</span>');
    } else {
      out.push('<span class="badge text" title="无 tool 定义：stream=true">纯文本 · 流式</span>');
    }
    if (raw.max_tokens !== null && raw.max_tokens !== undefined) {
      out.push('<span class="badge param" title="max_tokens">max ' + esc(raw.max_tokens) + '</span>');
    }
    if (raw.temperature !== null && raw.temperature !== undefined) {
      out.push('<span class="badge param" title="temperature">t ' + esc(raw.temperature) + '</span>');
    }
    var nInputs = Object.keys(m.inputs || {}).length;
    if (nInputs) out.push('<span class="badge param">' + nInputs + ' 输入</span>');
    if (WB.isDirty(m.id)) out.push('<span class="badge mod">已改</span>');
    if (WB.validation(m.id).unknown.length) out.push('<span class="badge warn" title="含未声明占位符">占位符?</span>');
    return out.join('');
  }

  function nodeInner(m) {
    var dot = (m.kind === 'llm' && WB.isDirty(m.id)) ? '<span class="mod-dot" title="提示词已修改"></span>' : '';
    return dot +
      '<div class="node-kicker">' + esc(m.kicker || '') + '</div>' +
      '<div class="node-title" title="' + esc(m.label) + '">' + esc(m.label) + '</div>' +
      '<div class="node-id">' + esc(m.id) + '</div>' +
      '<div class="node-badges">' + badgesHTML(m) + '</div>';
  }

  function nodeHTML(m) {
    var r = C.rectOf(m.id);
    var cls = 'node kind-' + m.kind;
    if (m.kind === 'llm' && WB.isDirty(m.id)) cls += ' modified';
    if (WB.selected === m.id) cls += ' selected';
    return '<div class="' + cls + '" data-id="' + esc(m.id) + '" style="left:' + r.x + 'px;top:' + r.y + 'px;width:' + r.w + 'px;height:' + r.h + 'px">' + nodeInner(m) + '</div>';
  }

  function renderNodes() {
    nodesLayer.innerHTML = WB.metaList.map(nodeHTML).join('');
  }

  C.refreshNode = function (id) {
    var m = WB.metaById[id];
    if (!m) return;
    var el = nodesLayer.querySelector('.node[data-id="' + id + '"]');
    if (!el) return;
    el.classList.toggle('modified', m.kind === 'llm' && WB.isDirty(id));
    el.classList.toggle('selected', WB.selected === id);
    el.innerHTML = nodeInner(m);
    var r = C.rectOf(id);
    el.style.left = r.x + 'px';
    el.style.top = r.y + 'px';
  };

  C.refreshAllNodes = function () {
    WB.metaList.forEach(function (m) {
      var el = nodesLayer.querySelector('.node[data-id="' + m.id + '"]');
      if (el) {
        el.classList.toggle('modified', m.kind === 'llm' && WB.isDirty(m.id));
        el.classList.toggle('selected', WB.selected === m.id);
        el.innerHTML = nodeInner(m);
      }
    });
  };

  C.selectStyles = function () {
    var all = nodesLayer.querySelectorAll('.node');
    for (var i = 0; i < all.length; i++) {
      all[i].classList.toggle('selected', all[i].getAttribute('data-id') === WB.selected);
    }
  };

  /* ---------- edges ---------- */

  var KIND_COLORS = { main: '#7a6c5a', data: '#5f7385', branch: '#a63b2a', resolved: '#3f6b58', loop: '#8a6427' };
  var GAP = 14;

  function renderDefs() {
    var html = '';
    Object.keys(KIND_COLORS).forEach(function (k) {
      html += '<marker id="arrow-' + k + '" viewBox="0 0 8 8" refX="7.4" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="userSpaceOnUse">' +
        '<path d="M0.6 0.8 L7.4 4 L0.6 7.2 z" fill="' + KIND_COLORS[k] + '"/></marker>';
    });
    document.getElementById('arrowDefs').innerHTML = html;
  }

  function anchor(r, side, off) {
    off = off || 0;
    if (side === 'r') return { x: r.x + r.w, y: r.y + r.h / 2 + off };
    if (side === 'l') return { x: r.x, y: r.y + r.h / 2 + off };
    if (side === 't') return { x: r.x + r.w / 2 + off, y: r.y };
    return { x: r.x + r.w / 2 + off, y: r.y + r.h };
  }

  function dir(side) {
    if (side === 'r') return { x: 1, y: 0 };
    if (side === 'l') return { x: -1, y: 0 };
    if (side === 't') return { x: 0, y: -1 };
    return { x: 0, y: 1 };
  }

  function autoSides(a, b) {
    var acx = a.x + a.w / 2, acy = a.y + a.h / 2;
    var bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
    var hgap = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
    var vgap = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
    var horizontal = hgap >= vgap;
    if (horizontal) {
      return bcx >= acx ? ['r', 'l'] : ['l', 'r'];
    }
    if (bcy >= acy) return ['b', 't'];
    return ['t', 'b'];
  }

  function dedupe(pts) {
    var out = [];
    pts.forEach(function (p) {
      var last = out[out.length - 1];
      if (last && Math.abs(last.x - p.x) < 0.01 && Math.abs(last.y - p.y) < 0.01) return;
      out.push({ x: p.x, y: p.y });
    });
    return out;
  }

  function routePoints(e, a, b) {
    var fs = e.fromSide;
    var ts = e.toSide;
    if (!fs || !ts) {
      var auto = autoSides(a, b);
      if (!fs) fs = auto[0];
      if (!ts) ts = auto[1];
    }
    var a1 = anchor(a, fs, e.fromOffset || 0);
    var b1 = anchor(b, ts, e.toOffset || 0);
    var pts = [a1];
    if (e.via && e.via.length) {
      e.via.forEach(function (p) { pts.push({ x: p[0], y: p[1] }); });
      pts.push(b1);
      return dedupe(pts);
    }
    var d1 = dir(fs);
    var d2 = dir(ts);
    var h1 = fs === 'r' || fs === 'l';
    var h2 = ts === 'r' || ts === 'l';
    if (h1 && h2) {
      if (Math.abs(a1.y - b1.y) < 0.5) {
        return dedupe([a1, b1]);
      }
      var p1 = { x: a1.x + d1.x * GAP, y: a1.y };
      var p2 = { x: b1.x + d2.x * GAP, y: b1.y };
      var mx = (p1.x + p2.x) / 2;
      return dedupe([a1, p1, { x: mx, y: p1.y }, { x: mx, y: p2.y }, p2, b1]);
    }
    if (!h1 && !h2) {
      if (Math.abs(a1.x - b1.x) < 0.5) {
        return dedupe([a1, b1]);
      }
      var q1 = { x: a1.x, y: a1.y + d1.y * GAP };
      var q2 = { x: b1.x, y: b1.y + d2.y * GAP };
      var my = (q1.y + q2.y) / 2;
      return dedupe([a1, q1, { x: q1.x, y: my }, { x: q2.x, y: my }, q2, b1]);
    }
    if (h1) {
      // horizontal departure, vertical arrival
      var okA = (b1.x - a1.x) * d1.x > 0 && (a1.y - b1.y) * d2.y > 0;
      if (okA) return dedupe([a1, { x: b1.x, y: a1.y }, b1]);
      var s1 = { x: a1.x + d1.x * GAP, y: a1.y };
      var t1 = { x: b1.x, y: b1.y + d2.y * GAP };
      return dedupe([a1, s1, { x: s1.x, y: t1.y }, t1, b1]);
    }
    // vertical departure, horizontal arrival
    var okB = (b1.y - a1.y) * d1.y > 0 && (a1.x - b1.x) * d2.x > 0;
    if (okB) return dedupe([a1, { x: a1.x, y: b1.y }, b1]);
    var s2 = { x: a1.x, y: a1.y + d1.y * GAP };
    var t2 = { x: b1.x + d2.x * GAP, y: b1.y };
    return dedupe([a1, s2, { x: t2.x, y: s2.y }, t2, b1]);
  }

  function roundedPath(pts, radius) {
    pts = dedupe(pts);
    if (pts.length < 2) return '';
    var d = 'M' + num(pts[0].x) + ' ' + num(pts[0].y);
    for (var i = 1; i < pts.length - 1; i++) {
      var p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
      var v1x = p0.x - p1.x, v1y = p0.y - p1.y;
      var v2x = p2.x - p1.x, v2y = p2.y - p1.y;
      var l1 = Math.sqrt(v1x * v1x + v1y * v1y);
      var l2 = Math.sqrt(v2x * v2x + v2y * v2y);
      if (l1 < 0.01 || l2 < 0.01) continue;
      // Collinear middle points need no corner.
      if (Math.abs(v1x * v2y - v1y * v2x) < 0.01) continue;
      var rr = Math.min(radius, l1 / 2, l2 / 2);
      var sx = p1.x + v1x / l1 * rr, sy = p1.y + v1y / l1 * rr;
      var ex = p1.x + v2x / l2 * rr, ey = p1.y + v2y / l2 * rr;
      d += ' L' + num(sx) + ' ' + num(sy) + ' Q' + num(p1.x) + ' ' + num(p1.y) + ' ' + num(ex) + ' ' + num(ey);
    }
    var last = pts[pts.length - 1];
    d += ' L' + num(last.x) + ' ' + num(last.y);
    return d;
  }

  function labelPoint(pts, e) {
    if (typeof e.lx === 'number' && typeof e.ly === 'number') return { x: e.lx, y: e.ly };
    var total = 0;
    var segs = [];
    for (var i = 1; i < pts.length; i++) {
      var len = Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
      segs.push({ a: pts[i - 1], b: pts[i], len: len });
      total += len;
    }
    var half = total / 2;
    var acc = 0;
    for (var j = 0; j < segs.length; j++) {
      var s = segs[j];
      if (acc + s.len >= half && s.len > 0) {
        var t = (half - acc) / s.len;
        return { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t };
      }
      acc += s.len;
    }
    return { x: pts[0].x, y: pts[0].y };
  }

  function edgeRelevant(e) {
    if (!matches) return null; // no active search
    if (matches.has(e.from) || matches.has(e.to)) return true;
    return false;
  }

  function renderEdges() {
    var html = '';
    var labelHtml = '';
    WB.edges.forEach(function (e, i) {
      var a = C.rectOf(e.from);
      var b = C.rectOf(e.to);
      var pts = routePoints(e, a, b);
      var d = roundedPath(pts, 8);
      var kind = e.kind || 'main';
      var rel = edgeRelevant(e);
      var cls = 'edge kind-' + kind;
      if (rel === true) cls += ' active';
      if (rel === false) cls += ' dim';
      html += '<path class="' + cls + '" data-e="' + i + '" d="' + d + '" marker-end="url(#arrow-' + kind + ')"></path>';
      if (e.label) {
        var lp = labelPoint(pts, e);
        var lcls = 'edge-label kind-' + kind;
        if (rel === true) lcls += ' active';
        if (rel === false) lcls += ' dim';
        labelHtml += '<div class="' + lcls + '" style="left:' + num(lp.x) + 'px;top:' + num(lp.y) + 'px">' + esc(e.label) + '</div>';
      }
    });
    edgesFlow.innerHTML = html;
    labelsLayer.innerHTML = labelHtml;
  }

  C.applySearch = function (idSet) {
    matches = idSet || null;
    C.currentMatches = matches;
    var all = nodesLayer.querySelectorAll('.node');
    for (var i = 0; i < all.length; i++) {
      var id = all[i].getAttribute('data-id');
      if (!matches) {
        all[i].classList.remove('dim');
        all[i].classList.remove('match');
      } else if (matches.has(id)) {
        all[i].classList.remove('dim');
        all[i].classList.add('match');
      } else {
        all[i].classList.add('dim');
        all[i].classList.remove('match');
      }
    }
    renderEdges();
  };

  C.mount = function () {
    viewport = document.getElementById('viewport');
    board = document.getElementById('board');
    groupsLayer = document.getElementById('groupsLayer');
    nodesLayer = document.getElementById('nodesLayer');
    labelsLayer = document.getElementById('labelsLayer');
    edgesFlow = document.getElementById('edgesFlow');
    zoomLabel = document.getElementById('zoomLabel');
    board.style.width = W + 'px';
    board.style.height = H + 'px';
    renderDefs();
    renderGroups();
    renderNodes();
    renderEdges();
  };

  C.rebuild = function () {
    renderGroups();
    renderNodes();
    renderEdges();
  };

  C.els = function () {
    return { viewport: viewport, board: board, nodesLayer: nodesLayer, labelsLayer: labelsLayer };
  };
})();
