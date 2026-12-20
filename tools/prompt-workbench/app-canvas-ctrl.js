/* Prompt workbench canvas part 2: pan/zoom, dragging, selection, keyboard navigation. */
(function () {
  'use strict';

  var WB = window.WB;
  var C = WB.Canvas;
  var viewport, board, nodesLayer;
  var animTimer = null;
  var drag = null;
  var pan = null;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  C.applyTransform = function (animate) {
    board.style.transform = 'translate(' + WB.panX + 'px,' + WB.panY + 'px) scale(' + WB.zoom + ')';
    document.getElementById('zoomLabel').textContent = Math.round(WB.zoom * 100) + '%';
    if (animate) {
      board.classList.add('anim');
      if (animTimer) clearTimeout(animTimer);
      animTimer = setTimeout(function () { board.classList.remove('anim'); animTimer = null; }, 230);
    }
  };

  C.fit = function (animate) {
    var r = viewport.getBoundingClientRect();
    var z = Math.min(r.width / C.W, r.height / C.H) * 0.965;
    WB.zoom = clamp(z, 0.35, 1.3);
    WB.panX = (r.width - C.W * WB.zoom) / 2;
    WB.panY = (r.height - C.H * WB.zoom) / 2;
    C.applyTransform(animate);
  };

  C.zoomAt = function (factor, cx, cy, animate) {
    var rect = viewport.getBoundingClientRect();
    var px = cx === undefined ? rect.width / 2 : cx;
    var py = cy === undefined ? rect.height / 2 : cy;
    var nz = clamp(WB.zoom * factor, 0.35, 2.4);
    if (nz === WB.zoom) return;
    var wx = (px - WB.panX) / WB.zoom;
    var wy = (py - WB.panY) / WB.zoom;
    WB.panX = px - wx * nz;
    WB.panY = py - wy * nz;
    WB.zoom = nz;
    C.applyTransform(animate);
  };

  C.centerOnNode = function (id, animate) {
    var r = C.rectOf(id);
    var vr = viewport.getBoundingClientRect();
    if (WB.zoom < 0.8) WB.zoom = 0.9;
    var px = (r.x + r.w / 2) * WB.zoom + WB.panX;
    var py = (r.y + r.h / 2) * WB.zoom + WB.panY;
    WB.panX += vr.width / 2 - px;
    WB.panY += vr.height / 2 - py;
    C.applyTransform(animate);
  };

  function nodeFullyVisible(id) {
    var r = C.rectOf(id);
    var vr = viewport.getBoundingClientRect();
    var x1 = r.x * WB.zoom + WB.panX, y1 = r.y * WB.zoom + WB.panY;
    var x2 = (r.x + r.w) * WB.zoom + WB.panX, y2 = (r.y + r.h) * WB.zoom + WB.panY;
    return x1 >= 8 && y1 >= 8 && x2 <= vr.width - 8 && y2 <= vr.height - 8;
  }

  WB.selectNode = function (id, opts) {
    opts = opts || {};
    if (WB.selected === id) {
      if (opts.center) C.centerOnNode(id, true);
      return;
    }
    WB.selected = id;
    C.selectStyles();
    if (WB.Inspector) WB.Inspector.render(id);
    var body = document.getElementById('inspectorBody');
    if (body) body.scrollTop = 0;
    if (id) {
      if (opts.center) {
        C.centerOnNode(id, true);
      } else if (!nodeFullyVisible(id)) {
        C.centerOnNode(id, true);
      }
    }
  };

  C.neighbor = function (id, dx, dy) {
    if (!id) return null;
    var base = C.rectOf(id);
    var cx = base.x + base.w / 2, cy = base.y + base.h / 2;
    var best = null, bestScore = Infinity;
    WB.metaList.forEach(function (m) {
      if (m.id === id) return;
      var r = C.rectOf(m.id);
      var nx = r.x + r.w / 2, ny = r.y + r.h / 2;
      var ddx = nx - cx, ddy = ny - cy;
      var primary, perp;
      if (dx !== 0) {
        if (ddx * dx <= 20) return;
        primary = Math.abs(ddx);
        perp = Math.abs(ddy);
      } else {
        if (ddy * dy <= 20) return;
        primary = Math.abs(ddy);
        perp = Math.abs(ddx);
      }
      var score = primary + perp * 2.4;
      if (score < bestScore) { bestScore = score; best = m.id; }
    });
    return best;
  };

  /* ---------- canvas events ---------- */

  function onWheel(e) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      var vr = viewport.getBoundingClientRect();
      C.zoomAt(e.deltaY < 0 ? 1.1 : 0.9, e.clientX - vr.left, e.clientY - vr.top, false);
    } else {
      WB.panX -= e.deltaX;
      WB.panY -= e.deltaY;
      C.applyTransform(false);
    }
  }

  function startPan(e) {
    var sx = e.clientX, sy = e.clientY;
    var ox = WB.panX, oy = WB.panY;
    var moved = false;
    pan = { sx: sx, sy: sy, ox: ox, oy: oy, moved: false };
    viewport.classList.add('panning');
    function move(ev) {
      var dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      pan.moved = moved;
      WB.panX = ox + dx;
      WB.panY = oy + dy;
      C.applyTransform(false);
    }
    function up() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      viewport.classList.remove('panning');
      if (!moved && WB.selected) WB.selectNode(null);
      pan = null;
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function onNodeDown(e) {
    if (e.button !== 0) return;
    var nodeEl = e.target.closest ? e.target.closest('.node') : null;
    if (!nodeEl) return;
    e.preventDefault();
    var id = nodeEl.getAttribute('data-id');
    if (WB.selected !== id) WB.selectNode(id, { keepView: true });
    var r = C.rectOf(id);
    var sx = e.clientX, sy = e.clientY;
    drag = { id: id, el: nodeEl, sx: sx, sy: sy, rx: r.x, ry: r.y, moved: false };

    function move(ev) {
      var dx = (ev.clientX - sx) / WB.zoom;
      var dy = (ev.clientY - sy) / WB.zoom;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      if (!drag.moved) {
        drag.moved = true;
        nodeEl.classList.add('dragging');
      }
      var nx = Math.round(clamp(r.x + dx, -30, C.W - 40));
      var ny = Math.round(clamp(r.y + dy, -30, C.H - 40));
      nodeEl.style.left = nx + 'px';
      nodeEl.style.top = ny + 'px';
      WB.positions[id] = { x: nx, y: ny };
      C.rebuildEdgesOnly();
    }
    function up() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      nodeEl.classList.remove('dragging');
      if (drag && drag.moved) {
        WB.scheduleSave();
        WB.toast('节点位置已保存到本地草稿');
      }
      drag = null;
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  C.rebuildEdgesOnly = function () {
    // Edges live in the parent module; re-run search-aware rendering via applySearch.
    C.applySearch(C.currentMatches || null);
  };

  C.bind = function () {
    var els = C.els();
    viewport = els.viewport;
    board = els.board;
    nodesLayer = els.nodesLayer;
    viewport.addEventListener('wheel', onWheel, { passive: false });
    viewport.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 && e.button !== 1) return;
      if (e.target.closest && e.target.closest('.node')) return;
      e.preventDefault();
      startPan(e);
    });
    nodesLayer.addEventListener('pointerdown', onNodeDown);
    nodesLayer.addEventListener('dblclick', function (e) {
      var nodeEl = e.target.closest ? e.target.closest('.node') : null;
      if (!nodeEl) return;
      var id = nodeEl.getAttribute('data-id');
      if (WB.selected !== id) WB.selectNode(id, { keepView: true });
      if (WB.Shell && WB.Shell.toggleFocus) WB.Shell.toggleFocus(true);
    });
    document.querySelectorAll('.canvas-tools button').forEach(function (b) {
      b.addEventListener('click', function () {
        var z = b.getAttribute('data-zoom');
        if (z === 'in') C.zoomAt(1.2, undefined, undefined, true);
        else if (z === 'out') C.zoomAt(1 / 1.2, undefined, undefined, true);
        else if (z === 'fit') C.fit(true);
        else if (z === 'center') {
          if (WB.selected) C.centerOnNode(WB.selected, true);
          else WB.toast('先选中一个节点');
        }
      });
    });
  };
})();
